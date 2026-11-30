export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { esInstitucional } from "@/lib/instancia";
import AdminShell from "./AdminShell";
import { contarPendientesDelEquipo } from "@/lib/medicos/pendientes-equipo";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user || !(await isAdmin(user.id))) {
    redirect("/dashboard");
  }

  const admin = createAdminClient();

  const [pendingMedicos, { count: pendingAlertas }] = await Promise.all([
    contarPendientesDelEquipo(admin),
    admin.from("alertas_admin").select("id", { count: "exact", head: true }).eq("estado", "pendiente"),
  ]);

  return (
    <AdminShell
      pendingMedicos={pendingMedicos ?? 0}
      pendingAlertas={pendingAlertas ?? 0}
      adminEmail={user.email ?? ""}
      institucional={esInstitucional()}
    >
      {children}
    </AdminShell>
  );
}
