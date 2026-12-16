const MODEL = "@cf/zai-org/glm-4.7-flash";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: corsHeaders,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    if (request.method !== "POST" || url.pathname !== "/moderate") {
      return json({ error: "Not Found" }, 404);
    }

    return handleModerate(request, env);
  },
};

async function handleModerate(request, env) {
  let body;

  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const content = body?.content;

  if (typeof content !== "string" || !content.trim()) {
    return json({ error: "Missing or invalid 'content' field" }, 400);
  }

  const prompt = `You are a strict content moderator for a social media platform called Quacky.

Decide whether the user's post is inappropriate for an all-ages social media platform.

Inappropriate content includes but is not limited to:
- hate speech
- threats or violence
- harassment or bullying
- severe profanity
- sexual content
- spam or scams
- self-harm encouragement
- sharing private personal information

Respond ONLY with valid JSON in this exact data shape:
\`\`\`json
{
  "is_inappropriate": boolean,
  "reason": string
};
\`\`\`
`;

  try {
    const aiResponse = await env.AI.run(MODEL, {
      messages: [
        {
          role: "user",
          content: `${prompt}

Post to moderate:
${content}`,
        },
      ],
    });

    const raw =
  aiResponse.response ??
  aiResponse.choices?.[0]?.message?.content ??
  "";
    const match = raw.match(/\{[\s\S]*\}/);

    if (!match) {
      throw new Error("No JSON found");
    }

    const result = JSON.parse(match[0]);

    if (
      typeof result.is_inappropriate !== "boolean" ||
      typeof result.reason !== "string"
    ) {
      throw new Error("Invalid AI response shape");
    }

    return json({
      is_inappropriate: result.is_inappropriate,
      reason: result.reason,
    });
  } catch (err) {
    return json({
      is_inappropriate: true,
      reason: "AI moderation failed, so this post was blocked for safety.",
      debug: String(err),
    });
  }
}
