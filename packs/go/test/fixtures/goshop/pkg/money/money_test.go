package money

import "testing"

func TestNew(t *testing.T) {
	if _, err := New(-1); err != ErrNegative {
		t.Fatal("want ErrNegative")
	}
	t.Run("positive", func(t *testing.T) {
		c, _ := New(250)
		if c.String() != "2.50" {
			t.Errorf("got %s", c)
		}
	})
}

func TestMain(m *testing.M) { m.Run() }

func testHelper(t *testing.T) { t.Helper() }

func BenchmarkAdd(b *testing.B) {
	for i := 0; i < b.N; i++ {
		Cents(1).Add(2)
	}
}

func ExampleCents_String() {
	println(Cents(150).String())
	// Output: 1.50
}

func FuzzNew(f *testing.F) {
	f.Add(int64(1))
	f.Fuzz(func(t *testing.T, c int64) { _, _ = New(c) })
}
