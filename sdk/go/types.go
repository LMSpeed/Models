package models

// Record is a JSON object. The catalog preserves optional fields at any depth,
// and enum values, including protocol names, are ordinary strings.
type Record map[string]any

type ModelCard struct {
	ID        string
	Fields    Record
	Providers []string
}

type Provider struct {
	ID     string
	Fields Record
	Models map[string]Record
}

type ModelsDocument struct {
	SchemaVersion int
	BuildHash     string
	Counts        Record
	Developers    map[string]Record
	Models        map[string]Record
	Aliases       map[string]string
}

type ProviderIndex struct {
	SchemaVersion int               `json:"schemaVersion"`
	BuildHash     string            `json:"buildHash"`
	Providers     map[string]Record `json:"providers"`
}

type Resolution struct {
	Status      string
	CanonicalID string
	Candidates  []string
}

type Filter struct {
	Type, Status, Input, Output, DeveloperID string
}
