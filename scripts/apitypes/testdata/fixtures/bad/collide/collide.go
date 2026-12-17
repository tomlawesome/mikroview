package collide

import (
	"fixtures/bad/collide/colla"
	"fixtures/bad/collide/collb"
)

//apitype:export
type Root struct {
	A colla.Kind `json:"a"`
	B collb.Kind `json:"b"`
}
