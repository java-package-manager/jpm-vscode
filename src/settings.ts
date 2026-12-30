import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import { getLanguageService, TextDocument, type Diagnostic, type CompletionItem, type JSONDocument, type LanguageService, type Range } from "vscode-json-languageservice";
import type { Projects } from "./projects.ts";
import { namesSchema } from "./server.ts";

const JSON_FILES: vscode.DocumentSelector = [
  { scheme: "file", language: "json" },
  { scheme: "file", language: "jsonc" },
];
/** VS Code reports what is not JSON by itself; the numbers of those problems are in this range. */
const SYNTAX = { from: 0x100, to: 0x2ff };
const SETTLE_MILLIS = 300;

/** Completion, documentation and problems in the settings files of a project's extensions, from the schema each extension names. */
export class SettingsSchemas implements vscode.Disposable {
  private readonly problems = vscode.languages.createDiagnosticCollection("jpm-settings");
  private readonly subscriptions: vscode.Disposable[];
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private schemas = new Map<string, string>();
  private json = service(this.schemas);

  constructor(projects: Projects) {
    this.subscriptions = [
      this.problems,
      projects.onDidChange(() => {
        this.schemas = schemas(projects);
        this.json = service(this.schemas);
        for (const doc of vscode.workspace.textDocuments) this.checkSoon(doc);
      }),
      vscode.workspace.onDidOpenTextDocument((doc) => this.checkSoon(doc)),
      vscode.workspace.onDidChangeTextDocument((e) => this.checkSoon(e.document)),
      vscode.workspace.onDidCloseTextDocument((doc) => this.forget(doc)),
      vscode.languages.registerCompletionItemProvider(
        JSON_FILES,
        { provideCompletionItems: (doc, at) => this.ask(doc, async (text, json) => {
          const list = await this.json.doComplete(text, at, json);
          return list && new vscode.CompletionList(list.items.map((i) => completion(i)), list.isIncomplete);
        }) },
        '"',
        ":",
        " ",
      ),
      vscode.languages.registerHoverProvider(JSON_FILES, {
        provideHover: (doc, at) => this.ask(doc, async (text, json) => {
          const hover = await this.json.doHover(text, at, json);
          return hover && new vscode.Hover([hover.contents].flat().map((c) => new vscode.MarkdownString(typeof c === "string" ? c : c.value)), hover.range && range(hover.range));
        }),
      }),
    ];
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    for (const s of this.subscriptions) s.dispose();
  }

  /** Whether a schema is known that the file does not name itself. */
  private described(doc: vscode.TextDocument): boolean {
    return this.schemas.has(doc.uri.toString()) && !namesSchema(doc);
  }

  private async ask<T>(doc: vscode.TextDocument, get: (text: TextDocument, json: JSONDocument) => PromiseLike<T | null | undefined>): Promise<T | undefined> {
    const schema = this.schemas.get(doc.uri.toString());
    if (!schema || !this.described(doc)) return undefined;
    const text = TextDocument.create(standIn(schema), doc.languageId, doc.version, doc.getText());
    return (await get(text, this.json.parseJSONDocument(text))) ?? undefined;
  }

  private checkSoon(doc: vscode.TextDocument): void {
    const key = doc.uri.toString();
    clearTimeout(this.timers.get(key));
    if (!this.described(doc)) {
      this.forget(doc);
      return;
    }
    this.timers.set(
      key,
      setTimeout(async () => {
        this.timers.delete(key);
        const version = doc.version;
        const found = await this.ask(doc, (text, json) => this.json.doValidation(text, json, { schemaValidation: "warning", comments: "ignore", trailingCommas: "ignore" }));
        if (!doc.isClosed && doc.version === version) this.problems.set(doc.uri, (found ?? []).filter(ofTheSchema).map(diagnostic));
      }, SETTLE_MILLIS),
    );
  }

  private forget(doc: vscode.TextDocument): void {
    clearTimeout(this.timers.get(doc.uri.toString()));
    this.timers.delete(doc.uri.toString());
    this.problems.delete(doc.uri);
  }
}

/** The schema of each settings file there can be: in a project's folder and in its modules'. */
function schemas(projects: Projects): Map<string, string> {
  const out = new Map<string, string>();
  for (const { root, project, extensions } of projects.loaded.values())
    for (const { settings } of extensions)
      for (const dir of settings ? [root, ...project.modules.map((m) => m.dir)] : [])
        out.set(vscode.Uri.file(join(dir, settings!.file)).toString(), isAbsolute(settings!.schema) ? vscode.Uri.file(settings!.schema).toString() : settings!.schema);
  return out;
}

/**
 * The address the JSON service knows the files of `schema` by. It matches files as patterns against a decoded address, which the
 * real one of a file on Windows, or with a space in its path, does not fit.
 */
function standIn(schema: string): string {
  return `jpm:/${Buffer.from(schema).toString("hex")}`;
}

function service(files: Map<string, string>): LanguageService {
  const json = getLanguageService({
    schemaRequestService: async (uri) => {
      const at = vscode.Uri.parse(uri);
      if (at.scheme === "file") return await readFile(at.fsPath, "utf8");
      if (at.scheme !== "https") throw new Error(`${uri} is neither a file nor an https address`);
      const answer = await fetch(uri);
      if (!answer.ok) throw new Error(`${uri}: ${answer.status} ${answer.statusText}`);
      return await answer.text();
    },
    clientCapabilities: { textDocument: { completion: { completionItem: { documentationFormat: ["markdown"], commitCharactersSupport: true } } } },
  });
  json.configure({ schemas: [...new Set(files.values())].map((uri) => ({ uri, fileMatch: [standIn(uri)] })) });
  return json;
}

function ofTheSchema({ code }: Diagnostic): boolean {
  return !(typeof code === "number" && code >= SYNTAX.from && code <= SYNTAX.to);
}

function range(r: Range): vscode.Range {
  return new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);
}

function diagnostic(d: Diagnostic): vscode.Diagnostic {
  const out = new vscode.Diagnostic(range(d.range), typeof d.message === "string" ? d.message : d.message.value, vscode.DiagnosticSeverity.Warning);
  out.source = "jpm";
  return out;
}

function completion(i: CompletionItem): vscode.CompletionItem {
  const out = new vscode.CompletionItem(i.label, i.kind && i.kind - 1);
  const { textEdit } = i;
  if (textEdit) {
    out.insertText = new vscode.SnippetString(textEdit.newText);
    out.range = "range" in textEdit ? range(textEdit.range) : { inserting: range(textEdit.insert), replacing: range(textEdit.replace) };
  } else if (i.insertText) out.insertText = new vscode.SnippetString(i.insertText);
  out.detail = i.detail;
  out.documentation = typeof i.documentation === "object" ? new vscode.MarkdownString(i.documentation.value) : i.documentation;
  out.filterText = i.filterText;
  out.sortText = i.sortText;
  return out;
}
