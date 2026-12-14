import { requireUser } from "@/lib/auth";
import PageShell from "@/components/PageShell";
import TimelinePanel from "@/components/TimelinePanel";

export const dynamic = "force-dynamic";

export default async function TimelinePage() {
  const user = await requireUser();
  return (
    <PageShell user={user} active="timeline">
      <TimelinePanel canUpload={user.canUpload} />
    </PageShell>
  );
}
