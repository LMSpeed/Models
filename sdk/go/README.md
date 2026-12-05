# LMSpeed models for Go

Read the LMSpeed v2 catalog with Go 1.23+. The SDK uses the standard library.

```go
import models "github.com/lmspeed/models/sdk/go"

client := models.NewClient(models.DefaultURL)
card, err := client.FetchModel(ctx, "openai/gpt-5.6-sol")
provider, err := client.FetchProvider(ctx, "openai")
index, err := client.FetchIndex(ctx)
modelSpecs, err := client.FetchModels(ctx)
catalog, err := client.Refresh(ctx)
```

`models.LoadJSON` loads a saved full catalog. `ResolveModelID` reports exact and scoped matches, ambiguity, and missing IDs. Use `GetModel`, `GetProvider`, `GetProviderModel`, or `FilterModels` to read the loaded data. `IconURL` takes an icon slug. Records expose JSON fields directly and preserve future enum strings.

The client shares in-flight requests and revalidates ETags independently. Pass a context with a deadline or cancellation. `NewClientWithHTTP` accepts a configured HTTP client. `Current` keeps the last successful full catalog. Treat cached results as read-only.
