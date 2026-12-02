"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { PageHeader } from "@omniroute/ui-kit/page-header";
import { Button } from "@/shared/components";
import ApiEndpointsTab from "../endpoint/ApiEndpointsTab";

export default function ApiEndpointsPage() {
  const tSidebar = useTranslations("sidebar");
  const tHeader = useTranslations("header");
  const router = useRouter();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        compact
        title={tSidebar("apiEndpoints")}
        description={tHeader("apiEndpointsDescription")}
      />
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="outline"
          onClick={() => router.push("/dashboard/api-endpoints/x-sorry")}
        >
          Open Unified AI Platform
        </Button>
      </div>
      <ApiEndpointsTab />
    </div>
  );
}
