module example.com/goshop

go 1.22

require (
	github.com/acme/ext v1.4.0
	github.com/stretchr/testify v1.9.0 // indirect
	golang.org/x/text v0.14.0
)

replace example.com/audit => ./libs/audit
