package marshalref

type Hidden struct{ N int }

func (Hidden) MarshalJSON() ([]byte, error) { return nil, nil }

//apitype:export
type Holder struct {
	H Hidden `json:"h"`
}
