package models

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "fixtures", "contracts", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestUserResolvesExactScopedAndAmbiguousNames(t *testing.T) {
	// Given a v2 catalog with case-sensitive aliases across namespaces.
	catalog, err := LoadJSON(fixture(t, "valid"), "https://example.org/catalog/")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Input, Namespace, Status, CanonicalID string
		Candidates                            []string
	}
	if err := json.Unmarshal(fixture(t, "resolution"), &cases); err != nil {
		t.Fatal(err)
	}
	for _, test := range cases {
		t.Run("user looks up "+test.Namespace+"/"+test.Input, func(t *testing.T) {
			// Given a case with or without a namespace.
			// When the user looks it up.
			result := catalog.ResolveModelID(test.Input, test.Namespace)
			// Then the canonical ID, ambiguity, or missing status matches the contract.
			if result.Status != test.Status || result.CanonicalID != test.CanonicalID ||
				!slices.Equal(result.Candidates, test.Candidates) {
				t.Fatalf("%+v differs from %+v", result, test)
			}
		})
	}
	if catalog.GetModel("Shared", "") != nil || catalog.GetModel("Shared", "example")["name"] != "Contract Chat" {
		t.Fatal("incorrect scoped and ambiguous lookup")
	}
	result := catalog.FilterModels(Filter{Type: "image", DeveloperID: "lab", Input: "text", Output: "image"})
	if len(result) != 1 || result[0]["name"] != "Contract Image" || len(catalog.FilterModels(Filter{Status: "missing"})) != 0 {
		t.Fatalf("wrong filter results: %v", result)
	}
	if url, err := catalog.IconURL("default"); err != nil || url != "https://example.org/catalog/v2/logos/default.svg" {
		t.Fatalf("icon URL %q: %v", url, err)
	}
}

func TestUserReadsCompilerEquivalentProviderModels(t *testing.T) {
	// Given normalized data with shared overrides and nested omissions.
	raw := fixture(t, "valid")
	catalog, err := LoadJSON(raw)
	if err != nil {
		t.Fatal(err)
	}
	// When the user reads a provider's resolved listings.
	provider := catalog.GetProvider("host")
	// Then every field matches the independently resolved compiler output.
	assertJSON(t, provider.Models, fixture(t, "resolved"))
	if provider.Fields["name"] != "Contract Host" || catalog.GetProviderModel("missing", "main") != nil {
		t.Fatal("incorrect provider metadata or missing provider lookup")
	}
	limit, _ := object(catalog.GetModel("lab/chat", "")["limit"])
	assertJSON(t, limit["image"], []byte(`{"max_bytes":4096}`))
	var invalid Record
	if err := json.Unmarshal(raw, &invalid); err != nil {
		t.Fatal(err)
	}
	providers, _ := object(invalid["providers"])
	host, _ := object(providers["host"])
	models, _ := object(host["models"])
	main, _ := object(models["main"])
	main["shared"] = []int{100}
	bad, err := json.Marshal(invalid)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := LoadJSON(bad); err == nil || !strings.Contains(err.Error(), "invalid shared override") {
		t.Fatalf("expected invalid shared reference error, got %v", err)
	}
}

func TestUserReadsFutureStringsAndNestedFields(t *testing.T) {
	// Given a catalog from a future publisher.
	catalog, err := LoadJSON(fixture(t, "future-compatible"))
	if err != nil {
		t.Fatal(err)
	}
	// When the user reads the future model and its API.
	model := catalog.GetModel("World", "example")
	hosted := catalog.GetProviderModel("host", "world")
	// Then model types, capabilities and API fields decode as open strings.
	if model["type"] != "3d-world" || model["status"] != "quantum-preview" || model["release_date"] != "2099-01-01" ||
		hosted["recommended_api"] != "world-streams" {
		t.Fatalf("incorrect model or protocol values: %v %v", model, hosted)
	}
	modalities, _ := object(model["modalities"])
	capabilities, _ := object(model["capabilities"])
	reasoning, _ := object(capabilities["reasoning"])
	api, _ := object(hosted["api"])
	world, _ := object(api["world-streams"])
	compat, _ := object(world["compatibility"])
	links, _ := model["links"].([]any)
	link, _ := object(links[0])
	if compat["reasoning_field"] != "spatial_reasoning" || link["type"] != "world-gallery" {
		t.Fatal("incorrect compatibility field or link type")
	}
	assertJSON(t, modalities["output"], []byte(`["volumetric-world"]`))
	assertJSON(t, capabilities["service_tier"], []byte(`["orbital-priority"]`))
	assertJSON(t, reasoning["effort"], []byte(`["world-scale"]`))
	limit, _ := object(model["limit"])
	cost, _ := object(hosted["cost"])
	for _, record := range []Record{model, capabilities, limit, cost, world, catalog.GetProvider("host").Fields} {
		assertJSON(t, record["future_geometry"], []byte(`{"layers":[{"coordinates":[1,2,3]}]}`))
	}
}

func TestUserGetsAnErrorForInvalidCatalogSkeletons(t *testing.T) {
	// Given malformed JSON, an old version and invalid v2 maps.
	inputs := []string{"{", "null", `{"schemaVersion":1}`, `{"schemaVersion":2,"models":[]}`}
	// When the user opens each file.
	// Then none is usable as a v2 catalog.
	for _, raw := range inputs {
		if _, err := LoadJSON([]byte(raw)); err == nil {
			t.Fatalf("accepted invalid catalog %q", raw)
		}
	}
}

func assertJSON(t *testing.T, actual any, expected []byte) {
	t.Helper()
	raw, err := json.Marshal(actual)
	if err != nil {
		t.Fatal(err)
	}
	var a, b any
	if err := json.Unmarshal(raw, &a); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(expected, &b); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(a, b) {
		t.Fatalf("JSON differs: %s != %s", raw, expected)
	}
}
