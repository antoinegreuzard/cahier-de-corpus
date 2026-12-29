// Une balise de mise en forme non fermée est rouverte dans chaque paragraphe :
// ce fichier de 26 Ko produit plus de quatre millions de nœuds.
export const denseHtml =
  "<p>" +
  Array.from({ length: 1_000 }, (_, i) => `<b id=${i}>`).join("") +
  "<p>x".repeat(4_000);
