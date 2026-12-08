//   ______                                 __
//  /      \                               /  |
// /$$$$$$  | __    __   ______    _______ $$ |   __  __    __
// $$ |  $$ |/  |  /  | /      \  /       |$$ |  /  |/  |  /  |
// $$ |  $$ |$$ |  $$ | $$$$$$  |/$$$$$$$/ $$ |_/$$/ $$ |  $$ |
// $$ |_ $$ |$$ |  $$ | /    $$ |$$ |      $$   $$<  $$ |  $$ |
// $$ / \$$ |$$ \__$$ |/$$$$$$$ |$$ \_____ $$$$$$  \ $$ \__$$ |
// $$ $$ $$< $$    $$/ $$    $$ |$$       |$$ | $$  |$$    $$ |
//  $$$$$$  | $$$$$$/   $$$$$$$/  $$$$$$$/ $$/   $$/  $$$$$$$ |
//      $$$/                                         /  \__$$ |
//                                                   $$    $$/
//                                                    $$$$$$/
//
// Linus Kang, 2026
// Work is licensed under the CC BY-NC 4.0 license.

import type { Instrumentation } from "next"

export async function register() {
    if (process.env.NEXT_RUNTIME === "nodejs") {
        await import("./instrumentation.node")
    }
}

export const onRequestError: Instrumentation.onRequestError = async (
    err,
    request,
    context
) => {
    if (process.env.NEXT_RUNTIME !== "nodejs") return

    const { logger, flushLogs } = await import("@/server/logger")
    const error = err instanceof Error ? err : new Error(String(err))
    const digest =
        typeof err === "object" && err !== null && "digest" in err
            ? String(err.digest)
            : undefined

    logger.error(
        {
            err: error,
            digest,
            method: request.method,
            path: request.path,
            routerKind: context.routerKind,
            routePath: context.routePath,
            routeType: context.routeType,
            renderSource: context.renderSource,
            revalidateReason: context.revalidateReason,
        },
        `Unhandled ${context.routeType} error on ${request.method} ${request.path}`
    )

    await flushLogs()
}
