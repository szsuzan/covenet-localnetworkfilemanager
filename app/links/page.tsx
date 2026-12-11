import { requireUser } from "@/lib/auth";
import LinksPanel from "@/components/LinksPanel";
import PageShell from "@/components/PageShell";

export const dynamic = "force-dynamic";

export default async function LinksPage() {
  const user = await requireUser();
  return (
    <PageShell user={user} active="links">
      <LinksPanel />
    </PageShell>
  );
}
