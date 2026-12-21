package app.businesscrm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MoneyTest {
    @Test fun formatsCents() {
        assertEquals("\$0.05", Money.format(5))
        assertEquals("\$1234.50", Money.format(123450))
        assertEquals("-\$2.00", Money.format(-200))
    }

    @Test fun parsesDollarsToCents() {
        assertEquals(1250L, Money.parse("12.5"))
        assertEquals(1250L, Money.parse(" \$12.50 "))
        assertEquals(100000L, Money.parse("1,000"))
        assertEquals(1L, Money.parse("0.005"))
        assertNull(Money.parse("-3"))
        assertNull(Money.parse("abc"))
    }
}
