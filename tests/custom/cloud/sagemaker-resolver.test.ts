/**
 * Endpoint resolution algorithm: explicit override, ProductId discovery,
 * skipping of unknown/absent ProductIds, tag/name tie-breaks, ambiguity, auth-error
 * propagation, and caching. Uses a fake discovery so there is no AWS dependency or network.
 */

import { DEFAULT_DISCOVERY_CACHE_TTL_IN_SECONDS } from "../../../src/cloud/aws/config";
import {
    normalizeName,
    type ResolverConfig,
    type SageMakerDiscovery,
    SageMakerEndpointResolver,
} from "../../../src/cloud/aws/resolver";
import { ProviderResolutionError } from "../../../src/cloud/providers";

const TTL_MS = DEFAULT_DISCOVERY_CACHE_TTL_IN_SECONDS * 1000;

function config(
    endpointMap: Record<string, string> = {},
    discoveryCacheTtlInSeconds = DEFAULT_DISCOVERY_CACHE_TTL_IN_SECONDS,
): ResolverConfig {
    return { region: "us-east-1", endpointMap, discoveryCacheTtlInSeconds };
}

// Fake product map keyed off the same shape as the real one: ProductId -> model name.
const PRODUCT_MAP: Readonly<Record<string, string>> = {
    "prod-lite": "voyage-4-lite",
    "prod-mm35": "voyage-multimodal-3.5",
    "prod-ctx4": "voyage-context-4",
    "prod-rr25": "rerank-2.5",
};

interface FakeEndpoint {
    name: string;
    productId?: string;
    modelTag?: string;
}

class FakeDiscovery implements SageMakerDiscovery {
    public listCalls = 0;
    constructor(private readonly endpoints: FakeEndpoint[]) {}

    async listInServiceEndpointNames(): Promise<string[]> {
        this.listCalls += 1;
        return this.endpoints.map((e) => e.name);
    }
    async getEndpointProductId(name: string): Promise<string | undefined> {
        return this.endpoints.find((e) => e.name === name)?.productId;
    }
    async getEndpointModelTag(name: string): Promise<string | undefined> {
        return this.endpoints.find((e) => e.name === name)?.modelTag;
    }
}

function resolver(
    discovery: SageMakerDiscovery,
    endpointMap: Record<string, string> = {},
    discoveryCacheTtlInSeconds?: number,
): SageMakerEndpointResolver {
    return new SageMakerEndpointResolver(config(endpointMap, discoveryCacheTtlInSeconds), discovery, PRODUCT_MAP);
}

describe("normalizeName", () => {
    test("lowercases and dots to dashes", () => {
        expect(normalizeName("Voyage.3.Large")).toBe("voyage-3-large");
    });
});

describe("SageMakerEndpointResolver", () => {
    test("T1 explicit map override wins, no AWS call", async () => {
        const discovery = new FakeDiscovery([]);
        const r = resolver(discovery, { "voyage-4-lite": "my-ep" });
        expect(await r.resolve("voyage-4-lite")).toBe("my-ep");
        expect(discovery.listCalls).toBe(0);
    });

    test("only an own endpoint map key can override discovery", async () => {
        const discovery = new FakeDiscovery([]);
        await expect(resolver(discovery).resolve("constructor")).rejects.toBeInstanceOf(ProviderResolutionError);
        await expect(resolver(discovery, { constructor: "ep-a" }).resolve("constructor")).resolves.toBe("ep-a");
    });

    test("single discovery candidate by ProductId", async () => {
        const discovery = new FakeDiscovery([
            { name: "ep-a", productId: "prod-lite" },
            { name: "ep-b", productId: "prod-rr25" },
        ]);
        expect(await resolver(discovery).resolve("voyage-4-lite")).toBe("ep-a");
    });

    test("dot-normalized model matches the mapped name", async () => {
        const discovery = new FakeDiscovery([{ name: "mm-ep", productId: "prod-mm35" }]);
        // Request uses the dotted public name; the map value is also dotted — both normalize.
        expect(await resolver(discovery).resolve("voyage-multimodal-3.5")).toBe("mm-ep");
    });

    test("unknown ProductId is skipped (not a public listing)", async () => {
        const discovery = new FakeDiscovery([{ name: "mm3-ep", productId: "prod-internal-mm3" }]);
        await expect(resolver(discovery).resolve("voyage-multimodal-3")).rejects.toBeInstanceOf(
            ProviderResolutionError,
        );
    });

    test("absent ProductId is skipped (self-built package)", async () => {
        const discovery = new FakeDiscovery([{ name: "self-ep", productId: undefined }]);
        await expect(resolver(discovery).resolve("voyage-4-lite")).rejects.toThrow(/No SageMaker endpoint found/);
    });

    test("no candidate throws an invalid_request resolution error", async () => {
        const discovery = new FakeDiscovery([{ name: "ep-a", productId: "prod-rr25" }]);
        const error = await resolver(discovery)
            .resolve("voyage-4-lite")
            .then(() => undefined)
            .catch((e) => e as ProviderResolutionError);
        expect(error).toBeInstanceOf(ProviderResolutionError);
        expect(error?.kind).toBe("invalid_request");
        expect(error?.message).toMatch(/No SageMaker endpoint found/);
    });

    test("multiple candidates without a tie-break throw an ambiguity error", async () => {
        const discovery = new FakeDiscovery([
            { name: "ep-a", productId: "prod-lite" },
            { name: "ep-b", productId: "prod-lite" },
        ]);
        const r = resolver(discovery);
        await expect(r.resolve("voyage-4-lite")).rejects.toBeInstanceOf(ProviderResolutionError);
        await expect(r.resolve("voyage-4-lite")).rejects.toThrow(/Multiple SageMaker endpoints/);
    });

    test("tie-break 1: exactly one of multiple candidates carries the voyageai:model tag", async () => {
        const discovery = new FakeDiscovery([
            { name: "ep-a", productId: "prod-lite" },
            { name: "ep-b", productId: "prod-lite", modelTag: "voyage-4-lite" },
        ]);
        expect(await resolver(discovery).resolve("voyage-4-lite")).toBe("ep-b");
    });

    test("tie-break 2: exactly one candidate's name equals normalize(model)", async () => {
        const discovery = new FakeDiscovery([
            { name: "ep-a", productId: "prod-mm35" },
            { name: "voyage-multimodal-3-5", productId: "prod-mm35" },
        ]);
        expect(await resolver(discovery).resolve("voyage-multimodal-3.5")).toBe("voyage-multimodal-3-5");
    });

    test("zero candidates: the voyageai:model tag reaches an unidentifiable endpoint", async () => {
        // Internal listing (unknown ProductId), but the user tagged the endpoint.
        const discovery = new FakeDiscovery([
            { name: "mm3-ep", productId: "prod-internal-mm3", modelTag: "voyage-multimodal-3" },
            { name: "other-ep", productId: "prod-rr25" },
        ]);
        expect(await resolver(discovery).resolve("voyage-multimodal-3")).toBe("mm3-ep");
    });

    test("zero candidates: tag and name cannot select an endpoint identified as another model", async () => {
        const discovery = new FakeDiscovery([
            { name: "voyage-4-lite", productId: "prod-rr25" },
            { name: "other", productId: "prod-mm35", modelTag: "voyage-4-lite" },
        ]);
        await expect(resolver(discovery).resolve("voyage-4-lite")).rejects.toBeInstanceOf(ProviderResolutionError);
    });

    test("zero candidates: a conventionally named endpoint reaches a self-built package", async () => {
        const discovery = new FakeDiscovery([{ name: "voyage-4-lite", productId: undefined }]);
        expect(await resolver(discovery).resolve("voyage-4-lite")).toBe("voyage-4-lite");
    });

    test("zero candidates with two matching tags stays an error", async () => {
        const discovery = new FakeDiscovery([
            { name: "ep-a", modelTag: "voyage-4-lite" },
            { name: "ep-b", modelTag: "voyage-4-lite" },
        ]);
        await expect(resolver(discovery).resolve("voyage-4-lite")).rejects.toThrow(/No SageMaker endpoint found/);
    });

    test("AccessDenied on the describe chain propagates as an authentication resolution error", async () => {
        const discovery = new FakeDiscovery([{ name: "ep-a", productId: "prod-lite" }]);
        discovery.getEndpointProductId = async (): Promise<string | undefined> => {
            throw new ProviderResolutionError("denied DescribeModelPackage", "authentication");
        };
        const error = await resolver(discovery)
            .resolve("voyage-4-lite")
            .then(() => undefined)
            .catch((e) => e as ProviderResolutionError);
        expect(error).toBeInstanceOf(ProviderResolutionError);
        expect(error?.kind).toBe("authentication");
    });

    describe("found endpoints", () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });
        afterEach(() => {
            vi.useRealTimers();
        });

        test("are reused for the TTL, then discovery runs again and sees a replaced endpoint", async () => {
            const endpoints: FakeEndpoint[] = [{ name: "ep-a", productId: "prod-lite" }];
            const discovery = new FakeDiscovery(endpoints);
            const r = resolver(discovery);
            expect(await r.resolve("voyage-4-lite")).toBe("ep-a");
            vi.advanceTimersByTime(TTL_MS - 1);
            expect(await r.resolve("voyage-4-lite")).toBe("ep-a");
            expect(discovery.listCalls).toBe(1);

            endpoints.splice(0, 1, { name: "ep-b", productId: "prod-lite" });
            vi.advanceTimersByTime(1);
            expect(await r.resolve("voyage-4-lite")).toBe("ep-b");
            expect(discovery.listCalls).toBe(2);
        });

        test("follow a custom TTL", async () => {
            const discovery = new FakeDiscovery([{ name: "ep-a", productId: "prod-lite" }]);
            const r = resolver(discovery, {}, 10);
            await r.resolve("voyage-4-lite");
            vi.advanceTimersByTime(9_999);
            await r.resolve("voyage-4-lite");
            vi.advanceTimersByTime(1);
            await r.resolve("voyage-4-lite");
            expect(discovery.listCalls).toBe(2);
        });

        test("are not cached with a TTL of 0", async () => {
            const discovery = new FakeDiscovery([{ name: "ep-a", productId: "prod-lite" }]);
            const r = resolver(discovery, {}, 0);
            await r.resolve("voyage-4-lite");
            await r.resolve("voyage-4-lite");
            expect(discovery.listCalls).toBe(2);
        });

        test("are kept for the life of the resolver with a TTL of Infinity", async () => {
            const discovery = new FakeDiscovery([{ name: "ep-a", productId: "prod-lite" }]);
            const r = resolver(discovery, {}, Number.POSITIVE_INFINITY);
            await r.resolve("voyage-4-lite");
            vi.advanceTimersByTime(365 * 24 * 3600 * 1000);
            await r.resolve("voyage-4-lite");
            expect(discovery.listCalls).toBe(1);
        });
    });

    describe("failed resolutions", () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });
        afterEach(() => {
            vi.useRealTimers();
        });

        test("are remembered for the TTL, so discovery does not run on every request", async () => {
            const endpoints: FakeEndpoint[] = [{ name: "ep-rr", productId: "prod-rr25" }];
            const discovery = new FakeDiscovery(endpoints);
            const r = resolver(discovery);

            await expect(r.resolve("voyage-4-lite")).rejects.toThrow(/No SageMaker endpoint found/);
            vi.advanceTimersByTime(TTL_MS - 1);
            await expect(r.resolve("voyage-4-lite")).rejects.toThrow(/No SageMaker endpoint found/);
            expect(discovery.listCalls).toBe(1);

            // An endpoint deployed later is found once the TTL has passed.
            endpoints.push({ name: "ep-lite", productId: "prod-lite" });
            vi.advanceTimersByTime(1);
            expect(await r.resolve("voyage-4-lite")).toBe("ep-lite");
            expect(discovery.listCalls).toBe(2);
        });

        test("are remembered per model", async () => {
            const discovery = new FakeDiscovery([{ name: "ep-rr", productId: "prod-rr25" }]);
            const r = resolver(discovery);
            await expect(r.resolve("voyage-4-lite")).rejects.toThrow(ProviderResolutionError);
            expect(await r.resolve("rerank-2.5")).toBe("ep-rr");
            expect(discovery.listCalls).toBe(2);
        });

        test("include missing discovery permissions", async () => {
            const discovery = new FakeDiscovery([]);
            discovery.listInServiceEndpointNames = async (): Promise<string[]> => {
                discovery.listCalls += 1;
                throw new ProviderResolutionError("denied ListEndpoints", "authentication");
            };
            const r = resolver(discovery);
            await expect(r.resolve("voyage-4-lite")).rejects.toThrow("denied ListEndpoints");
            await expect(r.resolve("voyage-4-lite")).rejects.toThrow("denied ListEndpoints");
            expect(discovery.listCalls).toBe(1);
        });

        test("do not include transient errors such as throttling", async () => {
            const discovery = new FakeDiscovery([{ name: "ep-a", productId: "prod-lite" }]);
            const list = discovery.listInServiceEndpointNames.bind(discovery);
            let throttled = true;
            discovery.listInServiceEndpointNames = async (): Promise<string[]> => {
                if (throttled) {
                    throttled = false;
                    discovery.listCalls += 1;
                    throw Object.assign(new Error("Rate exceeded"), { name: "ThrottlingException" });
                }
                return list();
            };
            const r = resolver(discovery);
            await expect(r.resolve("voyage-4-lite")).rejects.toThrow("Rate exceeded");
            expect(await r.resolve("voyage-4-lite")).toBe("ep-a");
            expect(discovery.listCalls).toBe(2);
        });
    });

    test("concurrent resolves are deduped", async () => {
        const discovery = new FakeDiscovery([{ name: "ep-a", productId: "prod-lite" }]);
        const r = resolver(discovery);
        const [a, b] = await Promise.all([r.resolve("voyage-4-lite"), r.resolve("voyage-4-lite")]);
        expect(a).toBe("ep-a");
        expect(b).toBe("ep-a");
        expect(discovery.listCalls).toBe(1);
    });
});
