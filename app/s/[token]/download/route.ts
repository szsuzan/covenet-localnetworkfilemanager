import { type NextRequest } from "next/server";
import { serveLinkFile } from "@/lib/linkStream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sub(req: NextRequest) {
  return new URL(req.url).searchParams.get("p");
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  return serveLinkFile(req, token, sub(req), { inline: false, head: false });
}

export async function HEAD(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  return serveLinkFile(req, token, sub(req), { inline: false, head: true });
}
