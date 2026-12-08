import { SpanStatusCode, trace } from "@opentelemetry/api"
import { initTRPC, TRPCError } from "@trpc/server"

import { auth } from "@/server/auth"
import { logger } from "@/server/logger"

export type TRPCAuthTier =
    | "public"
    | "session"
    | "admin"
    | "unlocked:posting"
    | "unlocked:commenting"
    | "unlocked:dms"
    | "unlocked:fuzzies"
    | "statsForNerds"

export type TRPCMeta = {
    description?: string
    auth?: TRPCAuthTier
    contentType?: "application/json" | "multipart/form-data"
}

export async function createTRPCContext({ req }: { req: Request }) {
    const session = await auth.api.getSession({
        headers: req.headers,
    })

    return {
        session,
        headers: req.headers,
    }
}

export type Context = Awaited<ReturnType<typeof createTRPCContext>>

const SENSITIVE_KEY_PATTERN =
    /password|secret|token|apikey|api_key|authorization|cookie|privatekey|private_key/i
const MAX_LOG_STRING_LENGTH = 500
const MAX_LOG_ARRAY_LENGTH = 20
const MAX_LOG_DEPTH = 4

function sanitizeForLog(value: unknown, depth = 0): unknown {
    if (value === null || value === undefined) return value

    if (typeof value === "string") {
        return value.length > MAX_LOG_STRING_LENGTH
            ? `${value.slice(0, MAX_LOG_STRING_LENGTH)}… (${value.length} chars)`
            : value
    }

    if (typeof value === "number" || typeof value === "boolean") {
        return value
    }

    if (value instanceof Date) {
        return value.toISOString()
    }

    if (typeof FormData !== "undefined" && value instanceof FormData) {
        const fields: string[] = []
        const files: Array<{ field: string; name: string; type: string; size: number }> = []
        for (const [key, entry] of value.entries()) {
            if (typeof File !== "undefined" && entry instanceof File) {
                files.push({
                    field: key,
                    name: entry.name,
                    type: entry.type,
                    size: entry.size,
                })
            } else {
                fields.push(key)
            }
        }
        return { formDataFields: fields, files }
    }

    if (depth >= MAX_LOG_DEPTH) {
        return "[truncated]"
    }

    if (Array.isArray(value)) {
        const sliced = value
            .slice(0, MAX_LOG_ARRAY_LENGTH)
            .map((item) => sanitizeForLog(item, depth + 1))
        if (value.length > MAX_LOG_ARRAY_LENGTH) {
            sliced.push(`… (+${value.length - MAX_LOG_ARRAY_LENGTH} more)`)
        }
        return sliced
    }

    if (typeof value === "object") {
        const sanitized: Record<string, unknown> = {}
        for (const [key, entry] of Object.entries(
            value as Record<string, unknown>
        )) {
            if (SENSITIVE_KEY_PATTERN.test(key)) {
                sanitized[key] = "[REDACTED]"
            } else {
                sanitized[key] = sanitizeForLog(entry, depth + 1)
            }
        }
        return sanitized
    }

    return String(value)
}

function extractResultId(data: unknown): string | undefined {
    if (!data || typeof data !== "object") return undefined
    const record = data as Record<string, unknown>
    if (typeof record.id === "string" || typeof record.id === "number") {
        return String(record.id)
    }
    if (
        record.post &&
        typeof record.post === "object" &&
        "id" in (record.post as Record<string, unknown>)
    ) {
        return String((record.post as Record<string, unknown>).id)
    }
    return undefined
}

const t = initTRPC.context<Context>().meta<TRPCMeta>().create()

const tracer = trace.getTracer("quacky.trpc")

const activityLoggingMiddleware = t.middleware(
    async ({ ctx, path, type, getRawInput, next }) => {
        const startedAt = Date.now()
        const user = ctx.session?.user
        const actor = user?.username
            ? `@${user.username}`
            : user?.id
              ? `user:${user.id}`
              : "anonymous"

        return tracer.startActiveSpan(
            `trpc.${type} ${path}`,
            {
                attributes: {
                    "trpc.path": path,
                    "trpc.type": type,
                    ...(user?.id ? { "user.id": user.id } : {}),
                    ...(user?.username
                        ? { "user.username": user.username }
                        : {}),
                },
            },
            async (span) => {
                try {
                    const result = await next()
                    const durationMs = Date.now() - startedAt

                    if (type === "mutation") {
                        let rawInput: unknown
                        try {
                            rawInput = await getRawInput()
                        } catch {
                            rawInput = undefined
                        }

                        const feature = path.split(".")[0] ?? path
                        const baseProps = {
                            eventType: "user_action",
                            action: path,
                            feature,
                            userId: user?.id,
                            username: user?.username,
                            userRole: user?.role,
                            requestId:
                                ctx.headers.get("x-request-id") ?? undefined,
                            durationMs,
                            input: sanitizeForLog(rawInput),
                        }

                        if (result.ok) {
                            const resultId = extractResultId(result.data)
                            logger.info(
                                {
                                    ...baseProps,
                                    outcome: "success",
                                    ...(resultId ? { resultId } : {}),
                                },
                                `User ${actor} performed ${path}`
                            )
                        } else {
                            const errorCode = result.error.code
                            span.setStatus({
                                code: SpanStatusCode.ERROR,
                                message: result.error.message,
                            })
                            span.recordException(result.error)

                            const logPayload = {
                                ...baseProps,
                                outcome: "error",
                                errorCode,
                                err: result.error,
                            }

                            if (errorCode === "INTERNAL_SERVER_ERROR") {
                                logger.error(
                                    logPayload,
                                    `User ${actor} failed ${path} (${errorCode})`
                                )
                            } else {
                                logger.warn(
                                    logPayload,
                                    `User ${actor} failed ${path} (${errorCode})`
                                )
                            }
                        }
                    } else if (!result.ok) {
                        span.setStatus({
                            code: SpanStatusCode.ERROR,
                            message: result.error.message,
                        })
                        if (result.error.code === "INTERNAL_SERVER_ERROR") {
                            span.recordException(result.error)
                        }
                    }

                    return result
                } catch (err) {
                    const error =
                        err instanceof Error ? err : new Error(String(err))
                    span.setStatus({
                        code: SpanStatusCode.ERROR,
                        message: error.message,
                    })
                    span.recordException(error)
                    throw err
                } finally {
                    span.end()
                }
            }
        )
    }
)

export const router = t.router
export const createCallerFactory = t.createCallerFactory

const baseProcedure = t.procedure.use(activityLoggingMiddleware)

export const publicProcedure = baseProcedure.meta({ auth: "public" })

export const protectedProcedure = baseProcedure
    .meta({ auth: "session" })
    .use(({ ctx, next }) => {
        if (!ctx.session) {
            throw new TRPCError({
                code: "UNAUTHORIZED",
                message: "Unauthorized",
            })
        }

        return next({
            ctx: {
                ...ctx,
                session: ctx.session,
            },
        })
    })

export const adminProcedure = protectedProcedure
    .meta({ auth: "admin" })
    .use(({ ctx, next }) => {
        if (ctx.session.user.role !== "admin") {
            throw new TRPCError({
                code: "FORBIDDEN",
                message: "You do not have permission to use this resource",
            })
        }

        return next({ ctx })
    })

export const postingProcedure = protectedProcedure
    .meta({ auth: "unlocked:posting" })
    .use(({ ctx, next }) => {
        if (!ctx.session.user.unlockedPosting) {
            throw new TRPCError({
                code: "FORBIDDEN",
                message:
                    "Posting is locked for your account. Please complete the quiz at /quiz/post to unlock posting!",
            })
        }

        return next({ ctx })
    })

export const dmsProcedure = protectedProcedure
    .meta({ auth: "unlocked:dms" })
    .use(({ ctx, next }) => {
        if (!ctx.session.user.unlockedDms) {
            throw new TRPCError({
                code: "FORBIDDEN",
                message:
                    "Direct messages are locked, please complete the DMs Quiz to unlock them.",
            })
        }

        return next({ ctx })
    })

export const fuzziesProcedure = protectedProcedure
    .meta({ auth: "unlocked:fuzzies" })
    .use(({ ctx, next }) => {
        if (!ctx.session.user.unlockedFuzzies) {
            throw new TRPCError({
                code: "FORBIDDEN",
                message:
                    "This feature is locked, please complete the Warm Fuzzies Quiz to unlock it.",
            })
        }

        return next({ ctx })
    })

export const statsForNerdsProcedure = protectedProcedure
    .meta({ auth: "statsForNerds" })
    .use(({ ctx, next }) => {
        if (!ctx.session.user.statsForNerds) {
            throw new TRPCError({
                code: "FORBIDDEN",
                message:
                    "To access this API, please enable 'Stats for Nerds' in your account settings to continue.",
            })
        }

        return next({ ctx })
    })
