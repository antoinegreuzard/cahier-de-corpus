import { AppLink } from "../src/AppLink.tsx";
export default function NotFound() {
  return (
    <main className="private-page">
      <h1>Cette page n’existe pas.</h1>
      <AppLink className="button" href="/">
        Revenir à l’accueil
      </AppLink>
    </main>
  );
}
