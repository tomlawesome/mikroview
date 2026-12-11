package embed

type Base struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type PtrBase struct {
	P string `json:"p"`
}

type Tagged struct {
	X string `json:"x"`
}

//apitype:export
type Outer struct {
	Base
	*PtrBase
	Tagged `json:"tagged"`
	Name   int `json:"name"`
}
