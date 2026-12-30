package words

class Greeting(private val name: String) {
    fun greet(): String = "hello $name"
}
