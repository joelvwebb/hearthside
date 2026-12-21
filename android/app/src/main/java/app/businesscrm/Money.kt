package app.businesscrm

import java.math.BigDecimal
import java.math.RoundingMode
import java.util.Locale

// The server stores money as whole cents; these helpers convert at the edges only.
object Money {
    fun format(cents: Long): String {
        val sign = if (cents < 0) "-" else ""
        val a = Math.abs(cents)
        return sign + "\$" + String.format(Locale.US, "%d.%02d", a / 100, a % 100)
    }

    // "12.5" -> 1250. Null when the text is not a non-negative amount.
    fun parse(text: String): Long? {
        val d = text.trim().removePrefix("$").replace(",", "").toBigDecimalOrNull() ?: return null
        if (d.signum() < 0) return null
        return d.multiply(BigDecimal(100)).setScale(0, RoundingMode.HALF_UP).toLong()
    }
}
