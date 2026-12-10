package generic

//apitype:export
type Box[T any] struct {
	V T `json:"v"`
}
