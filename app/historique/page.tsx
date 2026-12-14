import { Journal } from "../../src/Journal.tsx";
import { privatePage, searchQuery, type Search } from "../../lib/page.tsx";
export default async function Page({ searchParams }: { searchParams: Search }) {
  const query = await searchQuery(searchParams);

  return privatePage(
    query,

    <Journal history query={query.toString()} />,
    "historique",
  );
}
