package marshaljson

//apitype:export
type Wire struct{ N int }

func (Wire) MarshalJSON() ([]byte, error) { return nil, nil }
