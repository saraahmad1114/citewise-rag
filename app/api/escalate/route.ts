// POST /api/escalate: the person confirmed the hand-off card. Store it, then
// email the team through Resend when RESEND_API_KEY and ESCALATION_TO are set.
import { escalationEmailText, parseEscalationRequest } from "@/lib/escalate";
import { allow, clientIp, ESCALATE_PER_IP } from "@/lib/ratelimit";
import { serverClient } from "@/lib/supabase";

export async function POST(request: Request) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return Response.json({ error: "Server is missing Supabase settings" }, { status: 503 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const req = parseEscalationRequest(body);
  if ("error" in req) return Response.json({ error: req.error }, { status: 400 });

  const supabase = serverClient();
  if (!(await allow(supabase, ESCALATE_PER_IP, clientIp(request.headers)))) {
    return Response.json({ error: "Too many requests. Please try again later." }, { status: 429 });
  }
  const { data, error } = await supabase
    .from("escalations")
    .insert({ question: req.question, summary: req.summary, reason: req.reason, contact_email: req.contactEmail })
    .select("id")
    .single();
  if (error || !data) {
    console.error("escalation insert failed", error);
    return Response.json({ error: "Couldn't save the request. Please try again." }, { status: 502 });
  }

  let emailSent = false;
  if (process.env.RESEND_API_KEY && process.env.ESCALATION_TO) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.ESCALATION_FROM ?? "Citewise <onboarding@resend.dev>",
        to: [process.env.ESCALATION_TO],
        subject: `Citewise escalation #${data.id}`,
        text: escalationEmailText(req, data.id),
        ...(req.contactEmail ? { reply_to: req.contactEmail } : {}),
      }),
    });
    emailSent = res.ok;
    if (!res.ok) console.error("resend failed", res.status, await res.text());
    else await supabase.from("escalations").update({ email_sent: true }).eq("id", data.id);
  }

  return Response.json({ id: data.id, emailSent });
}
