// Go 1.26: new(expr) takes any expression (b1190). tree-sitter-go 0.25.0 parses only a type there; the pack's grammar
// patch (grammars/tree-sitter-go-0.25.0-new-expr.patch) parses all of these without an ERROR node.
package go126

import "time"

type Config struct {
	AccessLogs *bool
	Timeout    *time.Duration
	Name       *string
}

type Stack struct{ items []int }

func values(x int, xs []int, ch chan int, v any, p *int) {
	_ = new("x")
	_ = new(int64(600))
	_ = new(x + 1)
	_ = new(values)
	_ = new(time.Duration(5) * time.Second)
	_ = new(time.Now().Unix())
	_ = new(-x)
	_ = new(&x)
	_ = new(<-ch)
	_ = new(xs[0])
	_ = new(xs[1:])
	_ = new(v.(int))
	_ = new(1.5)
	_ = new(2i)
	_ = new('a')
	_ = new(`raw`)
	_ = new(true)
	_ = new(nil == v)
	_ = new(Stack{items: xs})
	_ = new([]int{1, 2})
	_ = new(func() int { return 1 })
	_ = Config{AccessLogs: new(false), Name: new("traefik"), Timeout: new(30 * time.Second)}
}

// The forms 0.25.0 already parsed keep their trees: a type stays a type.
func types() {
	_ = new(int)
	_ = new(Stack)
	_ = new(time.Duration)
	_ = new([]int)
	_ = new(map[string]int)
	_ = new(*Stack)
	_ = new(chan int)
	_ = new(struct{})
	_ = new([3]int)
	_ = new((Stack))
	_ = make([]int, 3)
	_ = make(chan int, 1+2)
}
