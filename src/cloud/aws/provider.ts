/**
 * The AWS SageMaker provider: the single object the client talks to.
 *
 * Everything SageMaker-specific hangs off here — configuration, credentials, endpoint
 * discovery, SigV4 signing, and the container's response quirks — and the client sees only
 * `resolve(model)` returning a `Transport`.
 *
 * Configuration is parsed and validated eagerly at construction (so a typo fails there, not
 * on the first call; only a region left to the AWS profile is checked on the first call), while
 * the AWS SDK and the credential/discovery machinery are built
 * lazily on first `resolve` — importing this module, and constructing the provider, never
 * requires the AWS packages.
 *
 * This provider NEVER declines silently: a model it cannot place
 * raises a `ProviderResolutionError` (the client decides between API fallback and
 * propagation). A SageMaker user has deployed — and pays for — specific endpoints; a typo'd
 * `endpointMap` silently billing the hosted API instead would hide real misconfiguration.
 */

import type { AuthStrategy, Provider, Transport } from "../providers.js";
import { type AwsDeps, loadAwsDeps, type SageMakerSigner } from "./awsDeps.js";
import {
    MISSING_REGION_MESSAGE,
    parseSageMakerOptions,
    type ResolvedSageMakerConfig,
    type SageMakerConfig,
    type SageMakerOptions,
} from "./config.js";
import { PRODUCT_MAP } from "./productMap.js";
import { SageMakerEndpointResolver } from "./resolver.js";
import { sageMakerResponseHandler } from "./responses.js";

// Standard partition only: no .com.cn / GovCloud URL formats.
function endpointBaseUrl(region: string, endpointName: string): string {
    return `https://runtime.sagemaker.${region}.amazonaws.com/endpoints/${endpointName}`;
}

/** Test seams; not part of the supported surface. */
export interface SageMakerProviderInternals {
    /** Replaces the lazy AWS SDK import with injected signer/discovery factories. */
    depsLoader?: () => Promise<AwsDeps>;
    /** Replaces the canonical Marketplace ProductId -> model table. */
    productMap?: Readonly<Record<string, string>>;
    /** Replaces `process.env` for config parsing (region fallback). */
    env?: Record<string, string | undefined>;
}

export class SageMakerProvider implements Provider {
    /** Provider alias, used in the API-fallback warning. */
    public readonly name: string = "aws";

    /**
     * The parsed options, static credentials included. A `#` private field, so logging or
     * serializing a provider (or a client holding it) never shows the credentials. Nothing else
     * the provider keeps on itself holds them: the signer and discovery capture them in closures.
     */
    readonly #config: SageMakerConfig;

    private readonly depsLoader: () => Promise<AwsDeps>;
    private readonly productMap: Readonly<Record<string, string>>;
    private depsPromise: Promise<AwsDeps> | undefined;
    private profileRegionPromise: Promise<string> | undefined;
    private signer: SageMakerSigner | undefined;
    private resolver: SageMakerEndpointResolver | undefined;

    constructor(options: SageMakerOptions = {}, internals: SageMakerProviderInternals = {}) {
        this.#config = parseSageMakerOptions(
            options,
            internals.env ?? (typeof process !== "undefined" ? process.env : {}),
        );
        this.depsLoader = internals.depsLoader ?? loadAwsDeps;
        this.productMap = internals.productMap ?? PRODUCT_MAP;
    }

    /**
     * Resolve `model` to a transport for its endpoint, or throw a `ProviderResolutionError`.
     * Never returns `undefined`: a model this provider cannot place is an error the client
     * decides what to do with (API fallback, or propagate).
     */
    public async resolve(model: string): Promise<Transport> {
        const config = await this.resolvedConfig();
        const endpointName = await this.getResolver(config).then((resolver) => resolver.resolve(model));
        return {
            baseUrl: endpointBaseUrl(config.region, endpointName),
            path: "/invocations",
            auth: this.authStrategy(config),
            responseHandler: sageMakerResponseHandler({
                model,
                endpointName,
                region: config.region,
            }),
        };
    }

    private async deps(): Promise<AwsDeps> {
        this.depsPromise ??= this.depsLoader();
        return this.depsPromise;
    }

    /**
     * The config with its region resolved: the configured one, else the AWS profile's. A region
     * found nowhere is a plain error, never a `ProviderResolutionError`, so it is not hidden by
     * the API fallback; it is not remembered, so fixing the profile takes effect.
     */
    private async resolvedConfig(): Promise<ResolvedSageMakerConfig> {
        const region = this.#config.region;
        if (region !== undefined) {
            return { ...this.#config, region };
        }
        this.profileRegionPromise ??= this.profileRegion().catch((error: unknown) => {
            this.profileRegionPromise = undefined;
            throw error;
        });
        return { ...this.#config, region: await this.profileRegionPromise };
    }

    private async profileRegion(): Promise<string> {
        const deps = await this.deps();
        let cause: unknown;
        try {
            const region = await deps.resolveRegion?.(this.#config);
            if (region != null && region.trim().length > 0) {
                return region;
            }
        } catch (error) {
            cause = error;
        }
        const error = new Error(MISSING_REGION_MESSAGE);
        (error as { cause?: unknown }).cause = cause;
        throw error;
    }

    private async getResolver(config: ResolvedSageMakerConfig): Promise<SageMakerEndpointResolver> {
        if (this.resolver === undefined) {
            const deps = await this.deps();
            this.resolver ??= new SageMakerEndpointResolver(
                {
                    region: config.region,
                    endpointMap: config.endpointMap,
                    discoveryCacheTtlInSeconds: config.discoveryCacheTtlInSeconds,
                },
                deps.createDiscovery(config),
                this.productMap,
            );
        }
        return this.resolver;
    }

    private authStrategy(config: ResolvedSageMakerConfig): AuthStrategy {
        return {
            buildHeaders: async (method, url, body, headers) => {
                if (this.signer === undefined) {
                    const deps = await this.deps();
                    this.signer ??= deps.createSigner(config);
                }
                return this.signer.sign({ method, url, headers, body: body ?? "" });
            },
        };
    }
}

/**
 * Build the SageMaker provider. Validation of `options` (credential combinations, unknown keys)
 * happens here, so misconfiguration throws at construction. The region may come from the AWS
 * profile, so a missing one is reported by the first request.
 *
 * @example
 *     import { VoyageAIClient, sagemakerProvider } from "voyageai";
 *
 *     const client = new VoyageAIClient({
 *         provider: sagemakerProvider({ region: "us-east-1" }),
 *     });
 */
export function sagemakerProvider(
    options: SageMakerOptions = {},
    internals?: SageMakerProviderInternals,
): SageMakerProvider {
    return new SageMakerProvider(options, internals);
}
