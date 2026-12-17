/**
 * AWS SageMaker configuration parsing and validation.
 *
 * Kept in lockstep with the Python SDK's `voyageai_cloud.aws` config: the options passed to
 * `sagemakerProvider` are parsed exactly once, when the provider is built, into a frozen
 * `SageMakerConfig`. Option validation errors are raised there, never at first call.
 *
 * The region comes from the `region` option, else `AWS_REGION` / `AWS_DEFAULT_REGION`; one that is
 * set but empty is an error at construction. When none is set, it is left to the AWS SDK on the first SageMaker request, which reads the `region` of
 * the AWS profile (`profileName`, else `AWS_PROFILE`, else `default`) from `~/.aws/config`; a
 * region found nowhere fails that request. Credential *resolution* (finding the actual keys) is
 * likewise deferred to the first SageMaker request.
 */

/** Public options accepted by `sagemakerProvider`. */
export interface SageMakerOptions {
    /**
     * AWS region of the endpoints. Falls back to `AWS_REGION` / `AWS_DEFAULT_REGION`, then to the
     * region of the AWS profile in `~/.aws/config`.
     */
    region?: string;
    /**
     * Explicit `model name -> endpoint name` entries, consulted before discovery. Optional: the
     * escape hatch for invoke-only IAM roles, endpoints that cannot be tagged, or picking one of
     * several endpoints that serve the same model. Listed models need only
     * `sagemaker:InvokeEndpoint`. Code only; it is never read from the environment.
     */
    endpointMap?: Record<string, string>;
    /** Explicit static credentials. */
    awsAccessKeyId?: string;
    /** Must be present iff `awsAccessKeyId` is present. */
    awsSecretAccessKey?: string;
    /** Optional; only valid together with the key pair. */
    awsSessionToken?: string;
    /** Named AWS profile. Mutually exclusive with explicit keys. */
    profileName?: string;
    /**
     * How long, in seconds, the endpoint discovery found for a model is reused before discovery
     * runs again: both a found endpoint and a model with no usable endpoint (served by the API
     * fallback, if a Voyage API key is set). Shorter picks up deployed, replaced or deleted
     * endpoints sooner; longer makes fewer SageMaker control-plane calls. `0` disables the cache,
     * `Infinity` keeps results for the life of the provider. Defaults to
     * {@link DEFAULT_DISCOVERY_CACHE_TTL_IN_SECONDS}. `endpointMap` entries need no discovery.
     */
    discoveryCacheTtlInSeconds?: number;
}

/** Default of {@link SageMakerOptions.discoveryCacheTtlInSeconds}: five minutes. */
export const DEFAULT_DISCOVERY_CACHE_TTL_IN_SECONDS = 300;

/** How credentials should be sourced when the AWS session is built. */
export type SageMakerCredentialSource =
    | {
          readonly type: "static";
          readonly accessKeyId: string;
          readonly secretAccessKey: string;
          readonly sessionToken?: string;
      }
    | { readonly type: "profile"; readonly profileName: string }
    | { readonly type: "default" };

/** Frozen, validated SageMaker configuration. */
export interface SageMakerConfig {
    /** `undefined` when neither the options nor the environment set one: the AWS profile decides. */
    readonly region: string | undefined;
    readonly endpointMap: Readonly<Record<string, string>>;
    readonly credentials: SageMakerCredentialSource;
    readonly discoveryCacheTtlInSeconds: number;
}

/** A {@link SageMakerConfig} whose region has been resolved, as the signer and discovery need it. */
export type ResolvedSageMakerConfig = SageMakerConfig & { readonly region: string };

const ALLOWED_KEYS: readonly string[] = [
    "region",
    "endpointMap",
    "awsAccessKeyId",
    "awsSecretAccessKey",
    "awsSessionToken",
    "profileName",
    "discoveryCacheTtlInSeconds",
];

type EnvLike = Record<string, string | undefined>;

/** Error message for a region found neither in the options, the environment nor the AWS profile. */
export const MISSING_REGION_MESSAGE: string =
    "SageMaker requires a region. Set `region` in the SageMaker options, the AWS_REGION / " +
    "AWS_DEFAULT_REGION environment variable, or `region` in the AWS profile (~/.aws/config).";

/**
 * The first of the `region` option, `AWS_REGION` and `AWS_DEFAULT_REGION` that is set. One that is
 * set but blank is an error, not a reason to use the next source: the region decides where requests
 * and their data go, so it must never be swapped silently. (The AWS SDK rejects an empty
 * `AWS_REGION` as well.)
 */
function configuredRegion(region: string | undefined, env: EnvLike): string | undefined {
    const sources: ReadonlyArray<readonly [string, string | undefined]> = [
        ["The `region` option", region],
        ["AWS_REGION", env.AWS_REGION],
        ["AWS_DEFAULT_REGION", env.AWS_DEFAULT_REGION],
    ];
    for (const [name, value] of sources) {
        if (value == null) {
            continue;
        }
        if (value.trim().length === 0) {
            throw new Error(
                `SageMaker: ${name} is set but empty. Set it to an AWS region (such as us-east-1) or unset it.`,
            );
        }
        return value;
    }
    return undefined;
}

function buildCredentialSource(options: SageMakerOptions): SageMakerCredentialSource {
    const hasAccessKey = options.awsAccessKeyId != null;
    const hasSecretKey = options.awsSecretAccessKey != null;
    const hasSessionToken = options.awsSessionToken != null;
    const hasProfile = options.profileName != null;

    if (hasProfile && (hasAccessKey || hasSecretKey || hasSessionToken)) {
        throw new Error("SageMaker: profileName is mutually exclusive with explicit AWS credentials.");
    }

    if (hasAccessKey !== hasSecretKey) {
        throw new Error("SageMaker: awsAccessKeyId and awsSecretAccessKey must be provided together.");
    }

    if (hasSessionToken && !hasAccessKey) {
        throw new Error("SageMaker: awsSessionToken is only valid together with the key pair.");
    }

    if (hasAccessKey) {
        return {
            type: "static",
            accessKeyId: options.awsAccessKeyId as string,
            secretAccessKey: options.awsSecretAccessKey as string,
            sessionToken: options.awsSessionToken,
        };
    }

    if (hasProfile) {
        return { type: "profile", profileName: options.profileName as string };
    }

    return { type: "default" };
}

/**
 * Parse the provider options (including the empty-object form) into a validated
 * {@link SageMakerConfig}. Unknown keys and invalid credential combinations raise here.
 */
export function parseSageMakerOptions(
    options: SageMakerOptions,
    env: EnvLike = typeof process !== "undefined" ? process.env : {},
): SageMakerConfig {
    const unknownKeys = Object.keys(options).filter((key) => !ALLOWED_KEYS.includes(key));
    if (unknownKeys.length > 0) {
        throw new Error(
            `SageMaker: unknown option(s) ${JSON.stringify(unknownKeys)}. Allowed options: ${JSON.stringify(ALLOWED_KEYS)}.`,
        );
    }

    const region = configuredRegion(options.region, env);
    const credentials = buildCredentialSource(options);
    const endpointMap: Record<string, string> = { ...(options.endpointMap ?? {}) };
    const discoveryCacheTtlInSeconds = parseCacheTtl(options.discoveryCacheTtlInSeconds);

    return Object.freeze({ region, endpointMap: Object.freeze(endpointMap), credentials, discoveryCacheTtlInSeconds });
}

function parseCacheTtl(value: number | undefined): number {
    if (value === undefined) {
        return DEFAULT_DISCOVERY_CACHE_TTL_IN_SECONDS;
    }
    if (typeof value !== "number" || Number.isNaN(value) || value < 0) {
        throw new Error(
            `SageMaker: discoveryCacheTtlInSeconds must be a number of seconds, 0 or more (got ${JSON.stringify(value)}).`,
        );
    }
    return value;
}
