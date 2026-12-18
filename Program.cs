using System.Net;
using System.Text.RegularExpressions;

if (args.Length != 1)
    throw new ArgumentException("Supply one new path for the fixture receiver database.");

var receiver = new Receiver(Path.GetFullPath(args[0]));
var builder = WebApplication.CreateBuilder(Array.Empty<string>());
builder.Logging.ClearProviders();
builder.WebHost.ConfigureKestrel(server =>
{
    server.Listen(IPAddress.Loopback, 0);
    server.Limits.MaxRequestBodySize = 2048;
});
var app = builder.Build();
app.MapPost("/deliver", receiver.Deliver);
app.MapGet("/fixture-proof", receiver.CompetingProof);
await app.StartAsync();
Console.WriteLine("READY " + app.Urls.Single());
await app.WaitForShutdownAsync();

record Delivery(string Tenant, string EventKey, string Sku, int Units);

sealed class Receiver
{
    private const string RaceKey = "EVT-RACE";
    private static readonly HashSet<string> Tenants = ["Harbor", "Ridge", "Drift", "Fallow"];
    private static readonly Regex EventKey = new("^[A-Z0-9-]{1,32}$", RegexOptions.CultureInvariant);
    private static readonly Regex Sku = new("^[0-9]{5}$", RegexOptions.CultureInvariant);
    private readonly object gateLock = new();
    private readonly HashSet<string> participants = [];
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly string path;

    public Receiver(string path)
    {
        this.path = path;
        if (File.Exists(path))
            throw new ArgumentException("A fresh fixture receiver database is required.");

        using var db = new Sqlite(path);
        db.Exec("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE effects(
                receipt INTEGER PRIMARY KEY,
                tenant TEXT NOT NULL, event_key TEXT NOT NULL, sku TEXT NOT NULL, units INTEGER NOT NULL,
                UNIQUE (tenant,event_key)
            );
            CREATE TABLE stock(
                tenant TEXT NOT NULL, sku TEXT NOT NULL, units INTEGER NOT NULL,
                PRIMARY KEY (tenant,sku)
            ) WITHOUT ROWID;
            """);
    }

    public IResult CompetingProof()
    {
        lock (gateLock)
            return Results.Json(new { participants = participants.Order().ToArray(), released = ready.Task.IsCompletedSuccessfully });
    }

    public async Task<IResult> Deliver(Delivery request, HttpContext context)
    {
        if (string.IsNullOrEmpty(request.Tenant) || !Tenants.Contains(request.Tenant)
            || string.IsNullOrEmpty(request.EventKey) || !EventKey.IsMatch(request.EventKey)
            || string.IsNullOrEmpty(request.Sku) || !Sku.IsMatch(request.Sku)
            || request.Units == 0 || request.Units is < -1000 or > 1000)
            return Results.BadRequest(new { kind = "invalid_delivery" });

        string worker = context.Request.Headers["X-Fixture-Worker"].ToString();
        if (worker is not ("A" or "B" or "S" or "R"))
            return Results.BadRequest(new { kind = "invalid_fixture_worker" });

        if (request.Tenant == "Fallow")
            return Results.Json(new { kind = "tenant_unavailable" }, statusCode: 503);

        // Delay before opening a connection. A slow tenant never owns the writer lock while waiting.
        if (request.Tenant == "Drift")
            await Task.Delay(TimeSpan.FromMilliseconds(520), context.RequestAborted);

        if (request.Tenant == "Harbor" && request.EventKey == RaceKey)
        {
            lock (gateLock)
            {
                if (!ready.Task.IsCompleted)
                {
                    participants.Add(worker);
                    if (participants.Count == 2)
                        ready.TrySetResult();
                }
            }
            try
            {
                await ready.Task.WaitAsync(TimeSpan.FromSeconds(3), context.RequestAborted);
            }
            catch (TimeoutException)
            {
                return Results.Json(new { kind = "competition_did_not_overlap" }, statusCode: 503);
            }
        }

        using var db = new Sqlite(path);
        return db.Write<IResult>(() =>
        {
            var row = db.Query("SELECT receipt,sku,units FROM effects WHERE tenant=? AND event_key=?",
                               request.Tenant, request.EventKey).SingleOrDefault();
            if (row is not null)
            {
                if ((string)row[1]! != request.Sku || (long)row[2]! != request.Units)
                    return Results.Conflict(new { kind = "conflict" });
                return Results.Ok(new { kind = "deduplicated", receipt = (long)row[0]! });
            }
            db.Query("INSERT INTO effects(tenant,event_key,sku,units) VALUES (?,?,?,?)",
                     request.Tenant, request.EventKey, request.Sku, request.Units);
            db.Query("""
                INSERT INTO stock(tenant,sku,units) VALUES (?,?,?)
                ON CONFLICT(tenant,sku) DO UPDATE SET units=stock.units+excluded.units
                """, request.Tenant, request.Sku, request.Units);
            var id = (long)db.Query("SELECT last_insert_rowid()").Single()[0]!;
            return Results.Ok(new { kind = "applied", receipt = id });
        });
    }
}
