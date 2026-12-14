import { CorpusPage } from "../../src/Corpus.tsx";
import { privatePage, searchQuery, type Search } from "../../lib/page.tsx";
export default async function Page({ searchParams }: { searchParams: Search }) {
  const query = await searchQuery(searchParams);

  return privatePage(
    query,

    <CorpusPage query={query.toString()} />,
    "corpus",
  );
}
