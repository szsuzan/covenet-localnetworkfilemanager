import { requireUser } from "@/lib/auth";
import PageShell from "@/components/PageShell";
import ProfilePanel from "@/components/ProfilePanel";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const user = await requireUser();
  return (
    <PageShell user={user} active="profile">
      <ProfilePanel user={user} />
    </PageShell>
  );
}
