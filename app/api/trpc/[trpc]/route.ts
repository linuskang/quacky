import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "@/server/api/root";
import { createTRPCContext } from "@/server/api/trpc";
import { logger } from "@/server/logger";

const handler = (req: Request) =>
    fetchRequestHandler({
        endpoint: "/api/trpc",
        req,
        router: appRouter,
        createContext: ({ req }) => createTRPCContext({ req }),
        onError: ({ path, type, error, ctx }) => {
            if (error.code === "INTERNAL_SERVER_ERROR") {
                logger.error(
                    {
                        eventType: "trpc_error",
                        action: path ?? "<no-path>",
                        trpcType: type,
                        errorCode: error.code,
                        userId: ctx?.session?.user?.id,
                        username: ctx?.session?.user?.username,
                        err: error.cause ?? error,
                    },
                    `tRPC error on ${path ?? "<no-path>"} (${error.code})`
                );
            }
            console.error(
                `[tRPC] Error on ${path ?? "<no-path>"} (${error.code}):`,
                error.cause ?? error
            );
        },
    });

export { handler as GET, handler as POST };
