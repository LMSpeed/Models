package models

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type cached[T any] struct {
	value T
	etag  string
}

type flight[T any] struct {
	cancel context.CancelFunc
	done   chan struct{}
	users  int
	value  T
	err    error
}

type endpoint[T any] struct {
	mu     sync.Mutex
	cached *cached[T]
	flight *flight[T]
}

func (e *endpoint[T]) load(ctx context.Context, request func(context.Context, *cached[T]) (*cached[T], error)) (T, error) {
	var zero T
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	e.mu.Lock()
	f := e.flight
	if f == nil {
		transport, cancel := context.WithCancel(context.WithoutCancel(ctx))
		f = &flight[T]{cancel: cancel, done: make(chan struct{})}
		e.flight = f
		previous := e.cached
		go func() {
			defer cancel()
			value, err := request(transport, previous)
			e.mu.Lock()
			defer e.mu.Unlock()
			f.err = err
			if err == nil {
				f.value = value.value
			}
			if e.flight == f {
				if err == nil {
					e.cached = value
				}
				e.flight = nil
			}
			close(f.done)
		}()
	}
	f.users++
	e.mu.Unlock()
	select {
	case <-f.done:
		return f.value, f.err
	case <-ctx.Done():
		e.mu.Lock()
		f.users--
		if f.users == 0 && e.flight == f {
			e.flight = nil
			f.cancel()
		}
		e.mu.Unlock()
		return zero, ctx.Err()
	}
}

type resources[T any] struct{ endpoints sync.Map }

func (r *resources[T]) endpoint(id string) *endpoint[T] {
	value, ok := r.endpoints.Load(id)
	if !ok {
		value, _ = r.endpoints.LoadOrStore(id, &endpoint[T]{})
	}
	return value.(*endpoint[T])
}

type Client struct {
	baseURL   string
	http      *http.Client
	full      endpoint[*Catalog]
	index     endpoint[*ProviderIndex]
	models    endpoint[*ModelsDocument]
	providers resources[*Provider]
	cards     resources[*ModelCard]
}

func NewClient(baseURL string) *Client {
	return NewClientWithHTTP(baseURL, &http.Client{Timeout: 30 * time.Second})
}

// NewClientWithHTTP uses the caller's HTTP client and its configured timeout.
func NewClientWithHTTP(baseURL string, client *http.Client) *Client {
	if baseURL == "" {
		baseURL = DefaultURL
	}
	return &Client{baseURL: strings.TrimRight(baseURL, "/"), http: client}
}

func (c *Client) Current() *Catalog {
	c.full.mu.Lock()
	defer c.full.mu.Unlock()
	if c.full.cached != nil {
		return c.full.cached.value
	}
	return nil
}

func load[T any](c *Client, ctx context.Context, e *endpoint[T], path string, decode func([]byte) (T, error)) (T, error) {
	return e.load(ctx, func(ctx context.Context, previous *cached[T]) (*cached[T], error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/v2/"+path+".json", nil)
		if err != nil {
			return nil, err
		}
		if previous != nil && previous.etag != "" {
			req.Header.Set("If-None-Match", previous.etag)
		}
		res, err := c.http.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		if res.StatusCode == http.StatusNotModified && previous != nil {
			return previous, nil
		}
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return nil, fmt.Errorf("catalog HTTP %d", res.StatusCode)
		}
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			return nil, err
		}
		value, err := decode(raw)
		if err != nil {
			return nil, err
		}
		return &cached[T]{value: value, etag: res.Header.Get("ETag")}, nil
	})
}

func (c *Client) Refresh(ctx context.Context) (*Catalog, error) {
	return load(c, ctx, &c.full, "api", func(raw []byte) (*Catalog, error) {
		return LoadJSON(raw, c.baseURL)
	})
}

func (c *Client) FetchModels(ctx context.Context) (*ModelsDocument, error) {
	return load(c, ctx, &c.models, "models", func(raw []byte) (*ModelsDocument, error) {
		var doc modelsDocument[Record]
		if err := json.Unmarshal(raw, &doc); err != nil {
			return nil, err
		}
		if err := doc.validate(); err != nil {
			return nil, err
		}
		result := doc.view(doc.Models)
		return &result, nil
	})
}

func (c *Client) FetchIndex(ctx context.Context) (*ProviderIndex, error) {
	return load(c, ctx, &c.index, "index", func(raw []byte) (*ProviderIndex, error) {
		var doc ProviderIndex
		if err := json.Unmarshal(raw, &doc); err != nil {
			return nil, err
		}
		if doc.SchemaVersion != SchemaVersion || doc.Providers == nil {
			return nil, fmt.Errorf("expected schemaVersion 2 and providers object")
		}
		return &doc, nil
	})
}

func pathSegment(value string) (string, error) {
	if value == "" || value == "." || value == ".." || strings.Contains(value, "/") {
		return "", fmt.Errorf("expected a single URL path segment")
	}
	return url.PathEscape(value), nil
}

func checkShard(fields Record, id string) error {
	if version, exists := fields["schemaVersion"]; exists && version != float64(SchemaVersion) {
		return fmt.Errorf("expected schemaVersion 2")
	}
	if fields["id"] != id {
		return fmt.Errorf("expected shard %s", id)
	}
	return nil
}

func (c *Client) FetchProvider(ctx context.Context, id string) (*Provider, error) {
	key, err := pathSegment(id)
	if err != nil {
		return nil, err
	}
	return load(c, ctx, c.providers.endpoint(id), "providers/"+key, func(raw []byte) (*Provider, error) {
		var fields Record
		if err := json.Unmarshal(raw, &fields); err != nil {
			return nil, err
		}
		if err := checkShard(fields, id); err != nil {
			return nil, err
		}
		entries, ok := object(fields["models"])
		if !ok {
			return nil, fmt.Errorf("expected provider models object")
		}
		models := make(map[string]Record, len(entries))
		for key, value := range entries {
			entry, ok := object(value)
			if !ok {
				return nil, fmt.Errorf("expected provider model object: %s", key)
			}
			models[key] = entry
		}
		delete(fields, "models")
		return &Provider{ID: id, Fields: fields, Models: models}, nil
	})
}

func (c *Client) FetchModel(ctx context.Context, id string) (*ModelCard, error) {
	developer, model, found := strings.Cut(id, "/")
	if !found {
		return nil, fmt.Errorf("expected developer/model canonical ID")
	}
	devKey, err := pathSegment(developer)
	if err != nil {
		return nil, err
	}
	modelKey, err := pathSegment(model)
	if err != nil {
		return nil, err
	}
	return load(c, ctx, c.cards.endpoint(id), "models/"+devKey+"/"+modelKey, func(raw []byte) (*ModelCard, error) {
		var fields Record
		if err := json.Unmarshal(raw, &fields); err != nil {
			return nil, err
		}
		if err := checkShard(fields, id); err != nil {
			return nil, err
		}
		list, ok := fields["providers"].([]any)
		if !ok {
			return nil, fmt.Errorf("expected model provider list")
		}
		providers := make([]string, len(list))
		for i, provider := range list {
			name, valid := provider.(string)
			if !valid {
				return nil, fmt.Errorf("expected provider ID string")
			}
			providers[i] = name
		}
		return &ModelCard{ID: id, Fields: fields, Providers: providers}, nil
	})
}
