import { test, ok } from "./harness.js";
import { screenHeading } from "../js/compass.js";

const near = (got, want, msg) => {
  const d = Math.abs(((got - want + 540) % 360) - 180);
  ok(d < 1, `${msg} : ${got.toFixed(1)}° au lieu de ${want}°`);
};

test("boussole : cap du haut de l'écran, téléphone à plat puis incliné", () => {
  for (const cap of [0, 45, 90, 200, 359]) {
    for (const tilt of [0, 30, 50, 65, 80, 90, 100]) near(screenHeading(360 - cap, tilt, 0), cap, `cap ${cap}, incliné ${tilt}`);
  }
});

test("boussole : téléphone couché, le cap suit l'écran", () => {
  near(screenHeading(90, 0, 0, 90), 0, "couché à gauche, à plat"); // haut de l'appareil à l'ouest
  near(screenHeading(270, 0, 0, 270), 0, "couché à droite, à plat");
  near(screenHeading(90, 0, -60, 90), 0, "couché à gauche, incliné vers soi");
});
