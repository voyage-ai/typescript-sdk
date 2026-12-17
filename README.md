# Voyage TypeScript Library

[![fern shield](https://img.shields.io/badge/%F0%9F%8C%BF-Built%20with%20Fern-brightgreen)](https://buildwithfern.com?utm_source=github&utm_medium=github&utm_campaign=readme&utm_source=Voyage%2FTypeScript)
[![npm shield](https://img.shields.io/npm/v/voyageai)](https://www.npmjs.com/package/voyageai)

The Voyage TypeScript library provides convenient access to the Voyage APIs from TypeScript.

## Table of Contents

- [Documentation](#documentation)
- [Installation](#installation)
- [Reference](#reference)
- [Batch Request](#batch-request)
- [Usage](#usage)
- [AWS SageMaker](#aws-sagemaker)
- [Request and Response Types](#request-and-response-types)
- [Exception Handling](#exception-handling)
- [Advanced](#advanced)
  - [Additional Headers](#additional-headers)
  - [Additional Query String Parameters](#additional-query-string-parameters)
  - [Retries](#retries)
  - [Timeouts](#timeouts)
  - [Aborting Requests](#aborting-requests)
  - [Access Raw Response Data](#access-raw-response-data)
  - [Logging](#logging)
  - [Runtime Compatibility](#runtime-compatibility)
- [Contributing](#contributing)

## Documentation

API reference documentation is available [here](https://docs.voyageai.com/reference/embeddings-api).

## Installation

```sh
npm i -s voyageai
```

## Reference

A full reference for this library is available [here](./reference.md).

## Batch request

The SDK supports batch requests. Instantiate and use the client similarly as above:

```typescript
import { VoyageAIClient } from "voyageai";

const client = new VoyageAIClient({ apiKey: "YOUR_API_KEY" });
await client.embed({
    input: ["input1", "input2", "input3", "input4"],
    model: "model",
});
```


## Usage

Instantiate and use the client with the following:

```typescript
import { VoyageAIClient } from "voyageai";

const client = new VoyageAIClient({ apiKey: "YOUR_API_KEY" });
await client.embed({
    input: "input",
    model: "model"
});
```

## AWS SageMaker

The SageMaker provider runs in Node.js. Install its AWS dependencies alongside `voyageai`
and use a Node.js release supported by the installed AWS SDK version. For example, AWS SDK
for JavaScript v3 version 3.1186.0 requires Node.js 20 or later.

```sh
npm install @aws-sdk/client-sagemaker @aws-sdk/credential-providers @smithy/signature-v4 @smithy/protocol-http @aws-crypto/sha256-js
```

Set `VOYAGE_CLOUD_PROVIDER=aws` to route requests from `VoyageAIClient` to SageMaker, including
requests from integrations that construct the client themselves. Set `AWS_REGION` or
`AWS_DEFAULT_REGION`, or configure the region in your AWS profile. The provider uses the AWS
credential chain and discovers in-service endpoints. Discovery uses
`sagemaker:ListEndpoints`, `DescribeEndpoint`, `DescribeEndpointConfig`, `DescribeModel`,
`DescribeModelPackage`, and `ListTags`. Inference uses `sagemaker:InvokeEndpoint`.

For applications that configure the provider in code, `endpointMap` lets you invoke a known
endpoint with only `sagemaker:InvokeEndpoint` permission for that model.

```typescript
import { SageMakerVoyageAIClient } from "voyageai";

const client = new SageMakerVoyageAIClient({
    region: "us-east-1",
    endpointMap: { "voyage-3.5": "my-voyage-endpoint" },
});
await client.embed({ model: "voyage-3.5", input: "hello" });
```

With `VOYAGE_CLOUD_PROVIDER` set, a model the provider cannot serve (no endpoint, an ambiguous
match, or an AWS discovery permission error) fails with a `ProviderResolutionError`; the input is
never sent to the hosted Voyage API, even if a Voyage API key is configured. A provider passed in
code (`SageMakerVoyageAIClient`, or the `provider` option) falls back to the Voyage API with a
warning in that case when a non-empty Voyage API key is configured; for SageMaker-only routing
there, leave the `apiKey` option and `VOYAGE_API_KEY` unset.

## Request and Response Types

The SDK exports all request and response types as TypeScript interfaces. Simply import them with the
following namespace:

```typescript
import { VoyageAI } from "voyageai";

const request: VoyageAI.EmbedRequest = {
    ...
};
```

## Exception Handling

When the API returns a non-success status code (4xx or 5xx response), a subclass of the following error
will be thrown.

```typescript
import { VoyageAIError } from "voyageai";

try {
    await client.embed(...);
} catch (err) {
    if (err instanceof VoyageAIError) {
        console.log(err.statusCode);
        console.log(err.message);
        console.log(err.body);
        console.log(err.rawResponse);
    }
}
```

## Advanced

### Additional Headers

If you would like to send additional headers as part of the request, use the `headers` request option.

```typescript
import { VoyageAIClient } from "voyageai";

const client = new VoyageAIClient({
    ...
    headers: {
        'X-Custom-Header': 'custom value'
    }
});

const response = await client.embed(..., {
    headers: {
        'X-Custom-Header': 'custom value'
    }
});
```

### Additional Query String Parameters

If you would like to send additional query string parameters as part of the request, use the `queryParams` request option.

```typescript
const response = await client.embed(..., {
    queryParams: {
        'customQueryParamKey': 'custom query param value'
    }
});
```

### Retries

The SDK is instrumented with automatic retries with exponential backoff. A request will be retried as long
as the request is deemed retryable and the number of retry attempts has not grown larger than the configured
retry limit (default: 2).

A request is deemed retryable when any of the following HTTP status codes is returned:

- [408](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/408) (Timeout)
- [429](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/429) (Too Many Requests)
- [5XX](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/500) (Internal Server Errors)

Use the `maxRetries` request option to configure this behavior.

```typescript
const response = await client.embed(..., {
    maxRetries: 0 // override maxRetries at the request level
});
```

### Timeouts

The SDK defaults to a 60 second timeout. Use the `timeoutInSeconds` option to configure this behavior.

```typescript
const response = await client.embed(..., {
    timeoutInSeconds: 30 // override timeout to 30s
});
```

### Aborting Requests

The SDK allows users to abort requests at any point by passing in an abort signal.

```typescript
const controller = new AbortController();
const response = await client.embed(..., {
    abortSignal: controller.signal
});
controller.abort(); // aborts the request
```

### Access Raw Response Data

The SDK provides access to raw response data, including headers, through the `.withRawResponse()` method.
The `.withRawResponse()` method returns a promise that results to an object with a `data` and a `rawResponse` property.

```typescript
const { data, rawResponse } = await client.embed(...).withRawResponse();

console.log(data);
console.log(rawResponse.headers['X-My-Header']);
```

### Logging

The SDK supports logging. You can configure the logger by passing in a `logging` object to the client options.

```typescript
import { VoyageAIClient, logging } from "voyageai";

const client = new VoyageAIClient({
    ...
    logging: {
        level: logging.LogLevel.Debug, // defaults to logging.LogLevel.Info
        logger: new logging.ConsoleLogger(), // defaults to ConsoleLogger
        silent: false, // defaults to true, set to false to enable logging
    }
});
```
The `logging` object can have the following properties:
- `level`: The log level to use. Defaults to `logging.LogLevel.Info`.
- `logger`: The logger to use. Defaults to a `logging.ConsoleLogger`.
- `silent`: Whether to silence the logger. Defaults to `true`.

The `level` property can be one of the following values:
- `logging.LogLevel.Debug`
- `logging.LogLevel.Info`
- `logging.LogLevel.Warn`
- `logging.LogLevel.Error`

To provide a custom logger, you can pass in an object that implements the `logging.ILogger` interface.

<details>
<summary>Custom logger examples</summary>

Here's an example using the popular `winston` logging library.
```ts
import winston from 'winston';

const winstonLogger = winston.createLogger({...});

const logger: logging.ILogger = {
    debug: (msg, ...args) => winstonLogger.debug(msg, ...args),
    info: (msg, ...args) => winstonLogger.info(msg, ...args),
    warn: (msg, ...args) => winstonLogger.warn(msg, ...args),
    error: (msg, ...args) => winstonLogger.error(msg, ...args),
};
```

Here's an example using the popular `pino` logging library.

```ts
import pino from 'pino';

const pinoLogger = pino({...});

const logger: logging.ILogger = {
  debug: (msg, ...args) => pinoLogger.debug(args, msg),
  info: (msg, ...args) => pinoLogger.info(args, msg),
  warn: (msg, ...args) => pinoLogger.warn(args, msg),
  error: (msg, ...args) => pinoLogger.error(args, msg),
};
```
</details>


### Runtime Compatibility


The SDK defaults to `node-fetch` but will use the global fetch client if present. The SDK works in the following
runtimes:



- Node.js 18+
- Vercel
- Cloudflare Workers
- Deno v1.25+
- Bun 1.0+
- React Native

### Customizing Fetch Client

The SDK provides a way for you to customize the underlying HTTP client / Fetch function. If you're running in an
unsupported environment, this provides a way for you to break glass and ensure the SDK works.

```typescript
import { VoyageAIClient } from "voyageai";

const client = new VoyageAIClient({
    ...
    fetcher: // provide your implementation here
});
```

## Contributing

While we value open-source contributions to this SDK, this library is generated programmatically.
Additions made directly to this library would have to be moved over to our generation code,
otherwise they would be overwritten upon the next generated release. Feel free to open a PR as
a proof of concept, but know that we will not be able to merge it as-is. We suggest opening
an issue first to discuss with us!

On the other hand, contributions to the README are always very welcome!
