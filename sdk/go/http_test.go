// @e2e sdk-http
package models

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const testModel = "openai/gpt-5.6-sol"

var paths = [...]string{"/v2/models/openai/gpt-5.6-sol.json", "/v2/providers/openai.json",
	"/v2/index.json", "/v2/models.json", "/v2/api.json"}

type requestStats struct {
	Requests    int
	NotModified int
}

type httpFixture struct {
	t    *testing.T
	base string
	http *http.Client
}

func newFixture(t *testing.T, group string) httpFixture {
	t.Helper()
	base := os.Getenv("MODEL_TEST_BASE_URL")
	if base == "" {
		t.Fatal("run scripts/test-sdk.ts go to serve the compiled fixture")
	}
	return httpFixture{t, base + "/" + group, &http.Client{Timeout: 10 * time.Second}}
}

func (f httpFixture) request(method, path string, value any) {
	f.t.Helper()
	req, err := http.NewRequest(method, f.base+path, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	response, err := f.http.Do(req)
	if err != nil {
		f.t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		f.t.Fatalf("%s returned HTTP %d", path, response.StatusCode)
	}
	if value != nil {
		if err := json.NewDecoder(response.Body).Decode(value); err != nil {
			f.t.Fatal(err)
		}
	}
}

func (f httpFixture) control(mode string) {
	f.request(http.MethodPost, "/__control?"+mode, nil)
}

func (f httpFixture) stats() map[string]requestStats {
	var stats map[string]requestStats
	f.request(http.MethodGet, "/__stats", &stats)
	return stats
}

type awaitingContext struct {
	context.Context
	once  sync.Once
	ready chan struct{}
}

func (c *awaitingContext) Done() <-chan struct{} {
	c.once.Do(func() { c.ready <- struct{}{} })
	return c.Context.Done()
}

type answer[T any] struct {
	value T
	err   error
}

func start[T any](ctx context.Context, load func(context.Context) (T, error)) <-chan answer[T] {
	done := make(chan answer[T], 1)
	go func() {
		v, err := load(ctx)
		done <- answer[T]{v, err}
	}()
	return done
}

func unwrap[T any](t *testing.T, value answer[T]) T {
	t.Helper()
	if value.err != nil {
		t.Fatal(value.err)
	}
	return value.value
}

func TestUserLoadsFiveCompiledEndpointsOncePerFlight(t *testing.T) {
	// Given the real compiled resources on a server that can hold requests.
	f := newFixture(t, "go-endpoints")
	f.control("hold")
	c := NewClient(f.base)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ready := make(chan struct{}, 10)
	type batch struct {
		card     <-chan answer[*ModelCard]
		provider <-chan answer[*Provider]
		index    <-chan answer[*ProviderIndex]
		models   <-chan answer[*ModelsDocument]
		catalog  <-chan answer[*Catalog]
	}
	load := func() batch {
		waiter := func() context.Context { return &awaitingContext{Context: ctx, ready: ready} }
		return batch{
			start(waiter(), func(ctx context.Context) (*ModelCard, error) { return c.FetchModel(ctx, testModel) }),
			start(waiter(), func(ctx context.Context) (*Provider, error) { return c.FetchProvider(ctx, "openai") }),
			start(waiter(), c.FetchIndex), start(waiter(), c.FetchModels), start(waiter(), c.Refresh),
		}
	}
	// When two groups of readers request the same resources before responses arrive.
	a, b := load(), load()
	for range 10 {
		<-ready
	}
	f.request(http.MethodGet, "/__wait?count=5", nil)
	f.control("")
	// Then each path receives exactly one cold request and offers conditional revalidation.
	card, provider := unwrap(t, <-a.card), unwrap(t, <-a.provider)
	index, models, catalog := unwrap(t, <-a.index), unwrap(t, <-a.models), unwrap(t, <-a.catalog)
	if card.Fields["name"] != "GPT-5.6 Sol" || !slices.Contains(card.Providers, "openai") ||
		index.Providers["openai"]["modelCount"] != float64(len(provider.Models)) ||
		models.Models[testModel]["name"] != card.Fields["name"] || catalog.GetModel(testModel, "")["name"] != card.Fields["name"] {
		t.Fatal("wrong compiled HTTP content")
	}
	wire, err := json.Marshal(provider.Models["gpt-5.6-sol"])
	if err != nil {
		t.Fatal(err)
	}
	assertJSON(t, catalog.GetProviderModel("openai", "gpt-5.6-sol"), wire)
	firstStats := f.stats()
	if len(firstStats) != len(paths) {
		t.Fatalf("unexpected paths: %v", firstStats)
	}
	for _, path := range paths {
		if firstStats[path] != (requestStats{1, 0}) {
			t.Fatalf("%s duplicated: %v", path, firstStats)
		}
	}
	for _, other := range []batch{b, load()} {
		if unwrap(t, <-other.card) != card || unwrap(t, <-other.provider) != provider ||
			unwrap(t, <-other.index) != index || unwrap(t, <-other.models) != models ||
			unwrap(t, <-other.catalog) != catalog {
			t.Fatal("did not reuse responses")
		}
	}
	cachedStats := f.stats()
	for _, path := range paths {
		if cachedStats[path] != (requestStats{2, 1}) {
			t.Fatalf("%s was not conditionally revalidated: %v", path, cachedStats)
		}
	}
	if p, err := c.FetchProvider(ctx, "anthropic"); err != nil || p.ID != "anthropic" {
		t.Fatalf("independent provider shard failed: %v", err)
	}
	if m, err := c.FetchModel(ctx, "openai/gpt-5-mini"); err != nil || m.ID != "openai/gpt-5-mini" {
		t.Fatalf("independent model card failed: %v", err)
	}
}

func TestUserKeepsThePreviousCatalogOnRefreshFailure(t *testing.T) {
	// Given a successful refresh.
	f := newFixture(t, "go-retention")
	client := NewClient(f.base)
	ctx := context.Background()
	if client.Current() != nil {
		t.Fatal("unexpected current catalog before refresh")
	}
	previous, err := client.Refresh(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// When the server returns an HTTP error, invalid JSON, or an old schema.
	for _, fault := range []string{"http", "json", "schema"} {
		f.control("fault=" + fault)
		if _, err := client.Refresh(ctx); err == nil {
			t.Fatalf("refresh accepted %s error", fault)
		}
		// Then the client's last valid catalog is still current.
		if client.Current() != previous {
			t.Fatal("losing the current catalog after failure")
		}
	}
	f.control("")
	if next, err := client.Refresh(ctx); err != nil || next != previous || f.stats()[paths[4]] != (requestStats{5, 1}) {
		t.Fatalf("lost cached ETag after recovery: %v", err)
	}
	if _, err := client.FetchModel(ctx, "openai/nonexistent"); err == nil || !strings.Contains(err.Error(), "404") {
		t.Fatalf("expected missing model 404, got %v", err)
	}
	if _, err := client.FetchModel(ctx, "wrong"); err == nil {
		t.Fatal("accepted ID without developer")
	}
	if _, err := client.FetchProvider(ctx, ".."); err == nil {
		t.Fatal("accepted invalid provider ID")
	}
}

func TestUserCancelsOneWaiterAndControlsTimeout(t *testing.T) {
	// Given a held model request with two subscribers.
	f := newFixture(t, "go-cancel")
	f.control("hold")
	client := NewClient(f.base)
	ctx := context.Background()
	ready := make(chan struct{}, 2)
	cancelled, cancel := context.WithCancel(ctx)
	load := func(ctx context.Context) (*ModelCard, error) { return client.FetchModel(ctx, testModel) }
	first := start(&awaitingContext{Context: cancelled, ready: ready}, load)
	second := start(&awaitingContext{Context: ctx, ready: ready}, load)
	<-ready
	<-ready
	f.request(http.MethodGet, "/__wait?count=1", nil)
	// When one subscriber cancels before the response.
	cancel()
	if result := <-first; !errors.Is(result.err, context.Canceled) {
		t.Fatalf("expected caller cancellation, got %v", result.err)
	}
	f.control("")
	// Then the remaining subscriber receives the result from the same request.
	if card := unwrap(t, <-second); card.ID != testModel || f.stats()[paths[0]] != (requestStats{1, 0}) {
		t.Fatalf("cancellation interrupted the other subscriber: %v", card)
	}

	f.control("hold")
	timed := NewClientWithHTTP(f.base, &http.Client{Timeout: 50 * time.Millisecond})
	if _, err := timed.FetchIndex(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected configured HTTP timeout, got %v", err)
	}
	lone, cancel := context.WithCancel(ctx)
	pending := start(lone, func(ctx context.Context) (*Provider, error) { return client.FetchProvider(ctx, "openai") })
	f.request(http.MethodGet, "/__wait?count=1", nil)
	cancel()
	if result := <-pending; !errors.Is(result.err, context.Canceled) {
		t.Fatalf("expected last subscriber cancellation, got %v", result.err)
	}
	if _, err := client.FetchIndex(lone); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected an already-cancelled context to fail, got %v", err)
	}
	f.control("")
	if provider, err := client.FetchProvider(ctx, "openai"); err != nil || provider.ID != "openai" {
		t.Fatalf("could not retry cancelled endpoint: %v", err)
	}
}
