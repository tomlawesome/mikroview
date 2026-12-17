package dup

type A struct {
	X string `json:"x"`
}

type B struct {
	X string `json:"x"`
}

//apitype:export
type Dup struct {
	A
	B
}
