import { Documents } from "../../src/Documents.tsx";
import { privatePage, searchQuery, type Search } from "../../lib/page.tsx";
export default async function Page({ searchParams }: { searchParams: Search }) {
  const query = await searchQuery(searchParams);

  return privatePage(
    query,

    <Documents query={query.toString()} />,
    "documents",
  );
}
