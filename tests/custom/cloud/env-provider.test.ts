/**
 * Provider selection from `VOYAGE_CLOUD_PROVIDER` for clients constructed without a `provider`
 * option. No AWS calls are made: the AWS SDK loader is replaced with stand-ins that record the
 * configuration the provider hands to discovery, and report `eu-central-1` as the profile region.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { SageMakerConfig } from "../../../src/cloud/aws/config";
import { providerFromEnv } from "../../../src/cloud/env-provider";
import { type Provider, SageMakerProvider, VoyageAIClient } from "../../../src/extended/index";

const aws = vi.hoisted(() => ({ discoveryConfigs: [] as SageMakerConfig[] }));

vi.mock("../../../src/cloud/aws/awsDeps", async (importOriginal) => {
    const original = await importOriginal<typeof import("../../../src/cloud/aws/awsDeps")>();
    return {
        ...original,
        loadAwsDeps: async () => ({
            createSigner: () => ({ sign: async ({ headers }: { headers: Record<string, string> }) => headers }),
            createDiscovery: (config: SageMakerConfig) => {
                aws.discoveryConfigs.push(config);
                return {
                    listInServiceEndpointNames: async () => ["ep"],
                    getEndpointProductId: async () => undefined,
                    getEndpointModelTag: async () => "voyage-3",
                };
            },
            resolveRegion: async () => "eu-central-1",
        }),
    };
});

/** The configuration the provider resolves for its first request. */
async function resolvedConfig(provider: Provider | undefined): Promise<SageMakerConfig | undefined> {
    aws.discoveryConfigs.length = 0;
    await provider?.resolve("voyage-3");
    return aws.discoveryConfigs[0];
}

afterEach(() => {
    vi.unstubAllEnvs();
});

function stubAws(region = "us-east-1"): void {
    vi.stubEnv("VOYAGE_CLOUD_PROVIDER", "aws");
    vi.stubEnv("AWS_REGION", region);
}

describe("providerFromEnv", () => {
    test("unset, blank and 'voyage' mean the Voyage API", () => {
        expect(providerFromEnv({})).toBeUndefined();
        expect(providerFromEnv({ VOYAGE_CLOUD_PROVIDER: "  " })).toBeUndefined();
        expect(providerFromEnv({ VOYAGE_CLOUD_PROVIDER: "voyage" })).toBeUndefined();
    });

    test("'aws' builds the SageMaker provider from the standard AWS environment", async () => {
        const provider = providerFromEnv({ VOYAGE_CLOUD_PROVIDER: "aws", AWS_DEFAULT_REGION: "eu-west-1" });
        expect(provider).toBeInstanceOf(SageMakerProvider);
        expect(await resolvedConfig(provider)).toEqual({
            region: "eu-west-1",
            endpointMap: {},
            credentials: { type: "default" },
            discoveryCacheTtlInSeconds: 300,
        });
    });

    test("'aws' without a region leaves the region to the AWS profile", async () => {
        const provider = providerFromEnv({ VOYAGE_CLOUD_PROVIDER: "aws", AWS_PROFILE: "dev" });
        expect(provider).toBeInstanceOf(SageMakerProvider);
        expect((await resolvedConfig(provider))?.region).toBe("eu-central-1");
    });

    test("reserved and unknown values are rejected", () => {
        expect(() => providerFromEnv({ VOYAGE_CLOUD_PROVIDER: "gcp" })).toThrow(
            "VOYAGE_CLOUD_PROVIDER=gcp: the 'gcp' provider is reserved but not yet available in this version of voyageai.",
        );
        expect(() => providerFromEnv({ VOYAGE_CLOUD_PROVIDER: "sagemaker" })).toThrow(
            "VOYAGE_CLOUD_PROVIDER=sagemaker: unknown provider. Use one of: voyage, aws.",
        );
    });
});

describe("client provider selection", () => {
    test("without VOYAGE_CLOUD_PROVIDER a client uses the Voyage API", () => {
        expect(new VoyageAIClient({ apiKey: "key" }).provider).toBeUndefined();
    });

    test("VOYAGE_CLOUD_PROVIDER=aws routes new clients to SageMaker", () => {
        stubAws();
        expect(new VoyageAIClient().provider).toBeInstanceOf(SageMakerProvider);
    });

    test("clients built from the same environment share one provider (one discovery cache)", async () => {
        stubAws();
        const first = new VoyageAIClient().provider;
        expect(new VoyageAIClient().provider).toBe(first);

        stubAws("us-west-2");
        const other = new VoyageAIClient().provider;
        expect(other).not.toBe(first);
        expect((await resolvedConfig(other))?.region).toBe("us-west-2");
    });

    test("an unknown provider fails at construction", () => {
        vi.stubEnv("VOYAGE_CLOUD_PROVIDER", "sagemaker");
        expect(() => new VoyageAIClient()).toThrow(/unknown provider/);
    });

    test("an explicit provider option wins over the environment", () => {
        stubAws();
        const explicit: Provider = { name: "explicit", resolve: async () => undefined };
        expect(new VoyageAIClient({ provider: explicit }).provider).toBe(explicit);
    });

    test("the environment is read at construction", () => {
        const before = new VoyageAIClient({ apiKey: "key" });
        stubAws();
        expect(before.provider).toBeUndefined();
        expect(new VoyageAIClient().provider).toBeInstanceOf(SageMakerProvider);
    });
});
