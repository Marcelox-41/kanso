import test from "node:test";
import assert from "node:assert/strict";
import {
  getLanguage,
  getLocale,
  setLanguage,
  translateText,
} from "../js/i18n.js";

test("traduce etiquetas exactas y contadores", () => {
  setLanguage("en");
  assert.equal(getLanguage(), "en");
  assert.equal(getLocale(), "en-US");
  assert.equal(translateText("Ajustes"), "Settings");
  assert.equal(translateText("Añadir tarjeta"), "Add card");
  assert.equal(translateText("9 tarjetas"), "9 cards");
  assert.equal(translateText("1 tarjeta"), "1 card");
  assert.equal(translateText("4 personas"), "4 people");
  assert.equal(translateText("Búsqueda: “hola”"), "Search: “hola”");
});

test("traduce mensajes dinámicos de miembros y etiquetas", () => {
  setLanguage("en");
  assert.equal(
    translateText(
      "“Carla” dejará de ser miembro. Sus 1 tarjeta asignada quedará sin responsable.",
    ),
    "“Carla” will no longer be a member. Their 1 assigned card will have no assignee.",
  );
  assert.equal(
    translateText("“Carla” dejará de ser miembro del espacio."),
    "“Carla” will no longer be a member of this workspace.",
  );
  assert.equal(
    translateText("“Urgente” se quitará de 3 tarjetas."),
    "“Urgente” will be removed from 3 cards.",
  );
});

test("en español devuelve el texto original", () => {
  setLanguage("es");
  assert.equal(getLanguage(), "es");
  assert.equal(getLocale(), "es-ES");
  assert.equal(translateText("Ajustes"), "Ajustes");
  assert.equal(translateText("9 tarjetas"), "9 tarjetas");
});
