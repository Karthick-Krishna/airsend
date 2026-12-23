import { DashboardClient } from "@/components/DashboardClient";

export default async function ReceiveLinkPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  return (
    <DashboardClient
      initialTab="receive"
      initialCode={decodeURIComponent(code).toUpperCase()}
    />
  );
}
