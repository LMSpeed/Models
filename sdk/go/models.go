// Package models provides on-demand access to the LMSpeed v2 model catalog.
package models

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"

	"slices"
	"strconv"
	"strings"
)

const Version = "0.2.0"
const SchemaVersion = 2
const DefaultURL = "https://models.lmspeed.net"

type Catalog struct {
	ModelsDocument
	Providers map[string]*Provider
	baseURL   string
	names     map[string]Resolution
}

// wireModel remembers the protocol order for recommended_api. Go maps do not
// retain it, but the compiler uses the first protocol in JSON object order.
type wireModel struct {
	fields    Record
	protocols []string
}

func (m *wireModel) UnmarshalJSON(raw []byte) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	if fields == nil {
		return fmt.Errorf("expected model object")
	}
	m.fields = make(Record, len(fields))
	for key, field := range fields {
		var value any
		if key == "api" && len(field) != 0 && field[0] == '{' {
			decoder := json.NewDecoder(bytes.NewReader(field))
			if _, err := decoder.Token(); err != nil {
				return err
			}
			api := Record{}
			for decoder.More() {
				token, err := decoder.Token()
				if err != nil {
					return err
				}
				protocol := token.(string)
				var config any
				if err := decoder.Decode(&config); err != nil {
					return err
				}
				if _, exists := api[protocol]; !exists {
					m.protocols = append(m.protocols, protocol)
				}
				api[protocol] = config
			}
			value = api
		} else if err := json.Unmarshal(field, &value); err != nil {
			return err
		}
		m.fields[key] = value
	}
	return nil
}

type wireProvider struct {
	fields Record
	shared []wireModel
	models map[string]wireModel
}

func (p *wireProvider) UnmarshalJSON(raw []byte) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	if err := json.Unmarshal(fields["models"], &p.models); err != nil {
		return err
	}
	if p.models == nil {
		return fmt.Errorf("expected provider models object")
	}
	if shared, ok := fields["shared"]; ok {
		if err := json.Unmarshal(shared, &p.shared); err != nil {
			return err
		}
	}
	delete(fields, "shared")
	delete(fields, "models")
	p.fields = make(Record, len(fields))
	for key, field := range fields {
		var value any
		if err := json.Unmarshal(field, &value); err != nil {
			return err
		}
		p.fields[key] = value
	}
	return nil
}

type modelsDocument[M any] struct {
	SchemaVersion int               `json:"schemaVersion"`
	BuildHash     string            `json:"buildHash"`
	Counts        Record            `json:"counts"`
	Developers    map[string]Record `json:"developers"`
	Models        map[string]M      `json:"models"`
	Aliases       map[string]string `json:"aliases"`
}

func (doc modelsDocument[M]) validate() error {
	if doc.SchemaVersion != SchemaVersion {
		return fmt.Errorf("expected schemaVersion 2")
	}
	if doc.Counts == nil || doc.Developers == nil || doc.Models == nil || doc.Aliases == nil {
		return fmt.Errorf("expected counts, developers, models, and aliases objects")
	}
	return nil
}

func (doc modelsDocument[M]) view(models map[string]Record) ModelsDocument {
	return ModelsDocument{doc.SchemaVersion, doc.BuildHash, doc.Counts, doc.Developers, models, doc.Aliases}
}

// LoadJSON reads a full normalized v2 catalog. An optional base URL sets the
// prefix for IconURL.
func LoadJSON(raw []byte, baseURL ...string) (*Catalog, error) {
	var doc struct {
		modelsDocument[wireModel]
		Providers map[string]wireProvider `json:"providers"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	if err := doc.validate(); err != nil {
		return nil, err
	}
	if doc.Providers == nil {
		return nil, fmt.Errorf("expected providers object")
	}
	base := DefaultURL
	if len(baseURL) > 0 {
		base = strings.TrimRight(baseURL[0], "/")
	}
	models := make(map[string]Record, len(doc.Models))
	for id, model := range doc.Models {
		models[id] = model.fields
	}
	c := &Catalog{
		ModelsDocument: doc.view(models), baseURL: base,
		Providers: make(map[string]*Provider, len(doc.Providers)),
		names:     indexNames(models, doc.Aliases),
	}
	for id, wire := range doc.Providers {
		provider := &Provider{ID: id, Fields: wire.fields, Models: make(map[string]Record, len(wire.models))}
		for key, entry := range wire.models {
			model, err := resolveProviderModel(doc.Models, wire, id, key, entry)
			if err != nil {
				return nil, err
			}
			provider.Models[key] = model
		}
		c.Providers[id] = provider
	}
	return c, nil
}

func indexNames(models map[string]Record, aliases map[string]string) map[string]Resolution {
	candidates := make(map[string]map[string]struct{})
	add := func(key, id string) {
		if _, name, ok := strings.Cut(key, "/"); ok {
			if candidates[name] == nil {
				candidates[name] = make(map[string]struct{})
			}
			candidates[name][id] = struct{}{}
		}
	}
	for id := range models {
		add(id, id)
	}
	for key, id := range aliases {
		add(key, id)
	}
	names := make(map[string]Resolution, len(candidates))
	for name, ids := range candidates {
		list := slices.Sorted(maps.Keys(ids))
		if len(list) == 1 {
			names[name] = Resolution{Status: "resolved", CanonicalID: list[0]}
		} else {
			names[name] = Resolution{Status: "ambiguous", Candidates: list}
		}
	}
	return names
}

func (c *Catalog) ResolveModelID(value, namespace string) Resolution {
	if _, exists := c.Models[value]; exists {
		return Resolution{Status: "resolved", CanonicalID: value}
	}
	if namespace != "" {
		value = namespace + "/" + value
	}
	if _, exists := c.Models[value]; exists {
		return Resolution{Status: "resolved", CanonicalID: value}
	}
	if id, exists := c.Aliases[value]; exists {
		return Resolution{Status: "resolved", CanonicalID: id}
	}
	if namespace == "" {
		if result, ok := c.names[value]; ok {
			result.Candidates = slices.Clone(result.Candidates)
			return result
		}
	}
	return Resolution{Status: "not_found"}
}

func (c *Catalog) GetModel(value, namespace string) Record {
	return c.Models[c.ResolveModelID(value, namespace).CanonicalID]
}

func (c *Catalog) GetProvider(id string) *Provider { return c.Providers[id] }

func (c *Catalog) GetProviderModel(providerID, modelID string) Record {
	if provider := c.GetProvider(providerID); provider != nil {
		return provider.Models[modelID]
	}
	return nil
}

func matches(value any, expected string) bool { return expected == "" || value == expected }

func contains(value any, expected string) bool {
	if expected == "" {
		return true
	}
	items, _ := value.([]any)
	return slices.Contains(items, any(expected))
}

func (c *Catalog) FilterModels(filter Filter) []Record {
	results := []Record{}
	for id, model := range c.Models {
		modalities, _ := model["modalities"].(map[string]any)
		if matches(model["type"], filter.Type) && matches(model["status"], filter.Status) &&
			contains(modalities["input"], filter.Input) && contains(modalities["output"], filter.Output) &&
			(filter.DeveloperID == "" || strings.HasPrefix(id, filter.DeveloperID+"/")) {
			results = append(results, model)
		}
	}
	return results
}

func (c *Catalog) IconURL(icon string) (string, error) {
	segment, err := pathSegment(icon)
	if err != nil {
		return "", err
	}
	return c.baseURL + "/v2/logos/" + segment + ".svg", nil
}

func object(value any) (Record, bool) {
	switch value := value.(type) {
	case Record:
		return value, true
	case map[string]any:
		return Record(value), true
	default:
		return nil, false
	}
}

func omitAtPath(base Record, path []string) Record {
	key := path[0]
	value, ok := base[key]
	if key == "" || !ok {
		return base
	}
	result := maps.Clone(base)
	if len(path) == 1 {
		delete(result, key)
	} else if fields, ok := object(value); ok {
		if child := omitAtPath(fields, path[1:]); len(child) != 0 {
			result[key] = child
		} else {
			delete(result, key)
		}
	}
	return result
}

func equalTag(value, prior any) bool {
	switch value.(type) {
	case nil, string, bool, float64:
		return value == prior
	default:
		return false
	}
}

func matchingTags(previous, value Record) bool {
	for _, tag := range []string{"supported", "type"} {
		if next, exists := value[tag]; exists {
			if prior, found := previous[tag]; !found || !equalTag(next, prior) {
				return false
			}
		}
	}
	return true
}

func merge(base, overrides Record) Record {
	result := make(Record, len(base))
	maps.Copy(result, base)
	for key, value := range overrides {
		previous, oldObject := object(base[key])
		next, newObject := object(value)
		if oldObject && newObject && matchingTags(previous, next) {
			value = merge(previous, next)
		}
		result[key] = value
	}
	return result
}

func coalesce(values ...any) any {
	for _, value := range values {
		if value != nil {
			return value
		}
	}
	return nil
}

func resolveProviderModel(models map[string]wireModel, provider wireProvider, providerID, id string, entry wireModel) (Record, error) {
	canonicalID, _ := entry.fields["model"].(string)
	base := models[canonicalID]
	inherited := maps.Clone(base.fields)
	delete(inherited, "schema")
	overrides := Record{}
	var protocolOrder []string
	copyOverride := func(value wireModel) {
		maps.Copy(overrides, value.fields)
		if _, ok := value.fields["api"]; ok {
			protocolOrder = value.protocols
		}
	}
	if refs, ok := entry.fields["shared"].([]any); ok {
		for _, value := range refs {
			ref, ok := value.(float64)
			if !ok || ref < 0 || ref >= float64(len(provider.shared)) || float64(int(ref)) != ref {
				return nil, fmt.Errorf("invalid shared override %v for %s/%s", value, providerID, id)
			}
			copyOverride(provider.shared[int(ref)])
		}
	}
	local := maps.Clone(entry.fields)
	for _, key := range []string{"schema", "provider_model_id", "omit", "shared"} {
		delete(local, key)
	}
	copyOverride(wireModel{fields: local, protocols: entry.protocols})
	if paths, ok := entry.fields["omit"].([]any); ok {
		for _, path := range paths {
			if path, ok := path.(string); ok {
				inherited = omitAtPath(inherited, strings.Split(path, "."))
			}
		}
	}
	result := merge(inherited, overrides)
	result["id"] = id
	result["name"] = coalesce(overrides["name"], base.fields["name"], id)
	result["type"] = coalesce(overrides["type"], base.fields["type"], "chat")
	if api, ok := object(result["api"]); ok {
		protocols := make(Record, len(api))
		for protocol, value := range api {
			fields, ok := object(value)
			if !ok {
				return nil, fmt.Errorf("expected API object for %s/%s", providerID, id)
			}
			protocols[protocol] = protocolDefaults(provider.fields, fields)
		}
		result["api"] = protocols
		if result["recommended_api"] == nil {
			order := protocolOrder
			if inheritedAPI, ok := object(inherited["api"]); ok {
				overrideAPI, hasOverride := object(overrides["api"])
				if !hasOverride || matchingTags(inheritedAPI, overrideAPI) {
					order = append(slices.Clone(base.protocols), protocolOrder...)
				}
			}
			if first := firstProtocol(order, api); first != "" {
				result["recommended_api"] = first
			}
		}
	}
	return result, nil
}

func firstProtocol(order []string, api Record) string {
	first := ""
	minimum := uint64(1<<32 - 1)
	for _, name := range order {
		if _, exists := api[name]; !exists {
			continue
		}
		if first == "" {
			first = name
		}
		if index, err := strconv.ParseUint(name, 10, 32); err == nil &&
			index < minimum && strconv.FormatUint(index, 10) == name {
			first, minimum = name, index
		}
	}
	return first
}

func protocolDefaults(provider, api Record) Record {
	hints, _ := object(api["sdk"])
	aisdk, _ := coalesce(hints["aisdk"], provider["npm"]).(string)
	providerSDK, _ := provider["npm"].(string)
	opencode := hints["opencodeai"]
	if aisdk == providerSDK {
		opencode = coalesce(opencode, provider["opencodeai"])
	}
	fields := maps.Clone(api)
	delete(fields, "sdk")
	if baseURL := coalesce(api["base_url"], provider["api"]); baseURL != nil {
		fields["base_url"] = baseURL
	}
	sdk := Record{}
	if aisdk != "" && aisdk != "none" {
		sdk["aisdk"] = aisdk
	}
	if name, _ := opencode.(string); name != "" && name != "none" {
		sdk["opencodeai"] = name
	}
	if len(sdk) != 0 {
		fields["sdk"] = sdk
	}
	return fields
}
