const colors = ["#1a1a1a", "#e14e1b", "#4f6142", "#2b5ba1"];
let clicks = 0;

const btn = document.getElementById("colorBtn");
const counter = document.getElementById("counter");

btn.addEventListener("click", () => {
  clicks++;
  counter.textContent = `Clicked ${clicks} times`;
  const nextColor = colors[clicks % colors.length];
  btn.style.background = nextColor;
});
