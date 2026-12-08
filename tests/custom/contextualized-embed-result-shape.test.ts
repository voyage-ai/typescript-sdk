import { VoyageAIClient } from "../../src/extended/ExtendedClient";
import { mockServerPool } from "../mock-server/MockServerPool";

const rawResponseBody = {
    object: "list",
    data: [
        {
            object: "list",
            data: [
                { object: "embedding", embedding: [0.1, 0.2], index: 0 },
                { object: "embedding", embedding: [0.3, 0.4], index: 1 },
            ],
            index: 0,
        },
    ],
    model: "voyage-context-3",
    usage: { total_tokens: 7 },
};

function mockContextualized() {
    const server = mockServerPool.createServer();
    const client = new VoyageAIClient({ maxRetries: 0, apiKey: "test", environment: server.baseUrl });
    server
        .mockEndpoint()
        .post("/contextualizedembeddings")
        .respondWith()
        .statusCode(200)
        .jsonBody(rawResponseBody)
        .build();
    return client;
}

describe("contextualizedEmbed() result shape", () => {
    test("keeps the wrapped result fields", async () => {
        const result = await mockContextualized().contextualizedEmbed({
            inputs: [["a", "b"]],
            model: "voyage-context-3",
        });
        expect(result.results).toEqual([
            {
                index: 0,
                embeddings: [
                    [0.1, 0.2],
                    [0.3, 0.4],
                ],
                chunkTexts: undefined,
            },
        ]);
        expect(result.totalTokens).toBe(7);
        expect(result.rawResponse.model).toBe("voyage-context-3");
    });

    test("also exposes the API response fields, like the generated client", async () => {
        const result = await mockContextualized().contextualizedEmbed({
            inputs: [["a", "b"]],
            model: "voyage-context-3",
        });
        expect(result.model).toBe("voyage-context-3");
        expect(result.usage?.totalTokens).toBe(7);
        expect(result.data?.[0].data?.[1].embedding).toEqual([0.3, 0.4]);
    });

    test("returns an HttpResponsePromise: withRawResponse() works", async () => {
        const { data, rawResponse } = await mockContextualized()
            .contextualizedEmbed({ inputs: [["a", "b"]], model: "voyage-context-3" })
            .withRawResponse();
        expect(data.totalTokens).toBe(7);
        expect(rawResponse.headers).toBeDefined();
    });

    test("client-side chunkFn texts are returned", async () => {
        const result = await mockContextualized().contextualizedEmbed({
            inputs: ["a b"],
            model: "voyage-context-3",
            inputType: "query",
            chunkFn: () => ["a", "b"],
        });
        expect(result.chunkTexts).toEqual([["a", "b"]]);
    });

    test("validation errors reject instead of throwing synchronously", async () => {
        const client = new VoyageAIClient({ apiKey: "test" });
        let promise: Promise<unknown> | undefined;
        expect(() => {
            promise = client.contextualizedEmbed({ inputs: [], model: "voyage-context-3" });
        }).not.toThrow();
        await expect(promise).rejects.toThrow("inputs must not be empty");
    });
});
