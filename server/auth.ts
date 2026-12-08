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

import { betterAuth, APIError } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"
import { prisma } from "@/server/prisma"
import { env } from "@/env"
import { z } from "zod"
import { Resend } from "resend"
import { admin } from "better-auth/plugins"
import { NotificationService } from "@/server/helpers"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
// import { haveIBeenPwned } from "better-auth/plugins"
import { openAPI } from "better-auth/plugins"
import { Up } from "@/server/upstream"
import { canSignup, allowProfileChange } from "@/lib/var"
import { Admin } from "@/server/administration"
import { apiKey } from "@better-auth/api-key"
import { logger } from "@/server/logger"

const resend = new Resend(env.RESEND_API_KEY)

export async function getSession() {
    return auth.api.getSession({
        headers: await headers(),
    })
}

export async function requireSession() {
    const session = await auth.api.getSession({
        headers: await headers(),
    })

    if (!session) {
        redirect("/auth/login")
    }
    return session
}

export const auth = betterAuth({
    database: prismaAdapter(prisma, {
        provider: "postgresql",
    }),

    plugins: [
        admin({
            bannedUserMessage:
                "Your account is banned. Please see an administrator for assistance.",
        }),
        // haveIBeenPwned({
        //     customPasswordCompromisedMessage:
        //         "This password has been compromised in a data breach. Please choose a different password.",
        // }),
        openAPI(),
        apiKey(),
    ],

    emailAndPassword: {
        enabled: true,
        requireEmailVerification: false,
        sendResetPassword: async (data) => {
            await resend.emails.send({
                from: env.EMAIL_FROM,
                to: data.user.email,
                subject: "Reset your password",
                html: `
                        <p>Hi ${data.user.name},</p>
                        <p>Please click this link to reset your password:</p>
                        <a href="${data.url}">Reset Password</a>
                        <p>This link expires soon. If you didn't request this, you can safely ignore this email.</p>
                        <p><strong>Please do not reply to this email.</strong></p>
                    `,
            })
        },
    },

    emailVerification: {
        sendOnSignIn: true,
        sendOnSignUp: true,
        sendVerificationEmail: async (data) => {
            await resend.emails.send({
                from: env.EMAIL_FROM,
                to: data.user.email,
                subject: "Verify your email",
                html: `
                        <p>Hi ${data.user.name},</p>
                        <p>Please click this link to verify your email:</p>
                        <a href="${data.url}">Verify Email</a>
                        <p>If you didn't request this, please contact us at <a href="mailto:admin@quacky.space">admin@quacky.space</a> to have it resolved.</p>
                        <p><strong>Please do not reply to this email.</strong></p>
                    `,
            })
        },
    },

    user: {
        additionalFields: {
            username: {
                type: "string",
                // OAuth providers do not submit this application-specific field;
                // the create hook replaces this sentinel with a generated username.
                required: true,
                defaultValue: "",
                unique: true,
                validator: {
                    input: z
                        .string()
                        .min(5, "Username must be at least 5 characters long")
                        .max(
                            20,
                            "Username must be less than 20 characters long"
                        )
                        .regex(
                            /^[a-zA-Z0-9_]+$/,
                            "Username can only contain letters, numbers, and underscores"
                        ),
                },
            },
            statsForNerds: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            accessibilityModeEnabled: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            private: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            streamerMode: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            hideTips: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            bio: {
                type: "string",
                required: false,
            },
            bannerImage: {
                type: "string",
                required: false,
            },
            pronoun: {
                type: "string",
                required: false,
            },
            location: {
                type: "string",
                required: false,
            },
            website: {
                type: "string",
                required: false,
            },
            unlockedPosting: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            unlockedCommenting: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            unlockedDms: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            unlockedFuzzies: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            unlockedProfiles: {
                type: "boolean",
                required: false,
                defaultValue: false,
            },
            pushNotificationsEnabled: {
                type: "boolean",
                required: false,
                defaultValue: true,
            },
        },
    },

    databaseHooks: {
        user: {
            create: {
                before: async (user) => {
                    if (!canSignup) {
                        throw APIError.from("FORBIDDEN", {
                            code: "SIGNUP_DISABLED",
                            message:
                                "Signups are currently disabled. Contact an admin.",
                        })
                    }
                    let username = (user as Record<string, unknown>)
                        .username as string | undefined

                    if (!username) {
                        username = (user as Record<string, unknown>).email as
                            string | undefined

                        if (username) {
                            username = username
                                .split("@")[0]
                                .toLowerCase()
                                .replace(/[^a-z0-9_]/g, "")
                                .slice(0, 20)

                            if (username.length < 3) {
                                username = `${username}user`.slice(0, 20)
                            }
                        }
                    }

                    if (username) {
                        const existing = await prisma.user.findUnique({
                            where: { username },
                        })

                        if (existing) {
                            throw APIError.from("UNPROCESSABLE_ENTITY", {
                                code: "USERNAME_ALREADY_EXISTS",
                                message: "Username is already taken",
                            })
                        }

                        return {
                            data: {
                                ...user,
                                username,
                                ...(!user.image && {
                                    image: `https://api.dicebear.com/10.x/micah/svg?seed=${encodeURIComponent(user.name)}`,
                                }),
                            },
                        }
                    }

                    if (!user.image) {
                        return {
                            data: {
                                ...user,
                                image: `https://api.dicebear.com/10.x/micah/svg?seed=${encodeURIComponent(user.name)}`,
                            },
                        }
                    }
                },
                after: async (user) => {
                    logger.info(
                        {
                            eventType: "user_action",
                            action: "auth.signup",
                            feature: "auth",
                            userId: user.id,
                            username: user.username,
                            name: user.name,
                            outcome: "success",
                        },
                        `User @${user.username} signed up`
                    )
                    NotificationService.send(
                        user.id,
                        "quacky",
                        `Welcome to Quacky, ${user.name}!\n\nWe're so glad you're here. You can now start posting and interacting with your school community.\n\nBefore you start, we recommend you check out our [Community Standards](${env.BETTER_AUTH_URL}/terms) to ensure a safe and enjoyable experience for everyone.\n\nAfter, feel free to customise your [profile](${env.BETTER_AUTH_URL}/@${user.username}) to be yourself.\n\nIf you have any questions or need assistance, feel free to reach out at admin@quacky.space.\n\nHappy Quacking!\n**The Quacky Team**`
                    )
                    Up.ingest({
                        title: "New user signed up",
                        description: `User ${user.name} (@${user.username}) has signed up.`,
                        category: "user.signup",
                        icon: "🎉",
                        data: user,
                    }).catch(() => {})
                    Admin.postAsUser({
                        userId: "welcomer",
                        postContent: `Everyone, welcome @${user.username}!\n\nThey have just joined Quacky!`,
                    }).catch((err) => {
                        console.error("Failed to post welcome message:", err)
                    })
                },
            },
            update: {
                before: async (user, context) => {
                    if (!allowProfileChange) {
                        throw APIError.from("FORBIDDEN", {
                            code: "PROFILE_CHANGE_DISABLED",
                            message:
                                "Profile changes are currently disabled. Contact an admin.",
                        })
                    } else {
                        // The hook receives only the update payload, not the
                        // full user record, so resolve the id from the session.
                        const userId =
                            context?.context?.session?.user?.id ??
                            ("id" in user
                                ? (user.id as string | undefined)
                                : undefined)

                        if (userId) {
                            const existingUser = await prisma.user.findUnique({
                                where: { id: userId },
                                select: {
                                    unlockedProfiles: true,
                                    role: true,
                                },
                            })

                            if (
                                existingUser &&
                                !existingUser.unlockedProfiles &&
                                existingUser.role !== "admin"
                            ) {
                                throw APIError.from("FORBIDDEN", {
                                    code: "PROFILE_QUIZ_REQUIRED",
                                    message:
                                        "Complete the profile quiz before editing your profile.",
                                })
                            }
                        }

                        const username = (user as Record<string, unknown>)
                            .username as string | undefined
                        if (username) {
                            const existing = await prisma.user.findUnique({
                                where: { username },
                            })
                            if (existing) {
                                throw APIError.from("UNPROCESSABLE_ENTITY", {
                                    code: "USERNAME_ALREADY_EXISTS",
                                    message: "Username is already taken",
                                })
                            }
                        }
                    }
                },
                after: async (user) => {
                    logger.info(
                        {
                            eventType: "user_action",
                            action: "auth.profile_update",
                            feature: "auth",
                            userId: user.id,
                            username: user.username,
                            outcome: "success",
                        },
                        `User @${user.username} updated profile`
                    )
                },
            },
        },
        session: {
            create: {
                after: async (session) => {
                    logger.info(
                        {
                            eventType: "user_action",
                            action: "auth.signin",
                            feature: "auth",
                            userId: session.userId,
                            sessionId: session.id,
                            ipAddress: session.ipAddress ?? undefined,
                            userAgent: session.userAgent ?? undefined,
                            outcome: "success",
                        },
                        `User ${session.userId} signed in`
                    )
                },
            },
        },
    },

    socialProviders: {
        github: {
            clientId: env.GITHUB_CLIENT_ID,
            clientSecret: env.GITHUB_CLIENT_SECRET,
            disableSignUp: false,
        },
        google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
            disableSignUp: false,
        },
        microsoft: {
            clientId: env.MICROSOFT_CLIENT_ID,
            clientSecret: env.MICROSOFT_CLIENT_SECRET,
            disableSignUp: false,
        },
    },
})
