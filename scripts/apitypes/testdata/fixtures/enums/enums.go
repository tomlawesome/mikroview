package enums

import (
	_ "fixtures/enums/other"
	"fixtures/enums/types"
)

// Open is a set the server does not close.
//
//apitype:enum open
type Open string

const (
	OpenOne Open = "one"
	OpenTwo Open = "two"
)

type Bare string

type Level int

const (
	LevelLow Level = iota
	LevelHigh
)

//apitype:export
type Holder struct {
	M types.Mode `json:"m"`
	O Open       `json:"o"`
	B Bare       `json:"b"`
	L Level      `json:"l"`
}
