import { Reader } from "../../../src/Reader.tsx";
import { privatePage, searchQuery, type Search } from "../../../lib/page.tsx";
export default async function Page({
  searchParams,
  params,
}: {
  searchParams: Search;
  params: Promise<{ id: string }>;
}) {
  const query = await searchQuery(searchParams);
  const { id } = await params;
  return privatePage(
    query,

    <Reader id={id} query={query.toString()} />,
    "reader",
    id,
  );
}
