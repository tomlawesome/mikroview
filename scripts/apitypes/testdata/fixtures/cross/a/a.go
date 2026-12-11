package a

import "fixtures/cross/b"

//apitype:export
type A struct {
	One b.B  `json:"one"`
	Two *b.B `json:"two"`
}
