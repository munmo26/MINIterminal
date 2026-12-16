import TerminalWorkspace from "@/components/terminal/TerminalWorkspace";
import { getScreenerData } from "@/lib/queries";

export default async function HomePage() {
  const data = await getScreenerData();
  return <TerminalWorkspace initialData={data} />;
}