package marshaltext

//apitype:export
type TextWire struct{ N int }

func (TextWire) MarshalText() ([]byte, error) { return nil, nil }
