import { requireUser } from "@/lib/auth";
import PageShell from "@/components/PageShell";
import AlbumsPanel from "@/components/AlbumsPanel";

export const dynamic = "force-dynamic";

export default async function AlbumsPage() {
  const user = await requireUser();
  return (
    <PageShell user={user} active="albums">
      <AlbumsPanel />
    </PageShell>
  );
}
