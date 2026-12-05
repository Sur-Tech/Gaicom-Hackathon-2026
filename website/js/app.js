// Turn every <i data-lucide="..."> into an icon (needs internet)
if (window.lucide) lucide.createIcons();

// Switch pages when a sidebar link is clicked
const links = document.querySelectorAll(".nav-link");
const pages = document.querySelectorAll(".page");

links.forEach(function (link) {
  link.addEventListener("click", function (e) {
    e.preventDefault();
    links.forEach(l => l.classList.remove("active"));
    pages.forEach(p => p.classList.remove("active"));
    link.classList.add("active");
    document.getElementById(link.dataset.page).classList.add("active");
    document.getElementById("page-title").textContent = link.querySelector(".label").textContent;
  });
});

// Business picker: salons say "Appointments" instead of "Orders"
const picker = document.getElementById("business-picker");
picker.addEventListener("change", function () {
  const name = picker.options[picker.selectedIndex].text;
  document.getElementById("business-name").textContent = name;
  document.querySelector(".avatar").textContent = picker.value === "salon" ? "GH" : "TP";

  const ordersLink = document.querySelector('[data-page="orders"]');
  const newLabel = picker.value === "salon" ? "Appointments" : "Orders";
  ordersLink.querySelector(".label").textContent = newLabel;
  if (ordersLink.classList.contains("active")) {
    document.getElementById("page-title").textContent = newLabel;
  }
});

// Approve / Reject buttons: replace the buttons with the result
document.querySelectorAll(".approval").forEach(function (box) {
  box.querySelectorAll(".btn").forEach(function (button) {
    button.addEventListener("click", function () {
      const approved = button.textContent.trim() === "Approve";
      box.querySelectorAll(".btn").forEach(b => b.remove());
      const result = document.createElement("span");
      result.className = approved ? "badge good" : "badge bad";
      result.textContent = approved ? "Approved" : "Rejected";
      box.appendChild(result);
    });
  });
});

// Automations: add a typed rule to the list
document.getElementById("rule-add").addEventListener("click", function () {
  const input = document.getElementById("rule-input");
  if (input.value === "") return;

  const item = document.createElement("li");
  item.textContent = input.value + " ";
  const badge = document.createElement("span");
  badge.className = "badge good";
  badge.textContent = "On";
  item.appendChild(badge);

  document.getElementById("rule-list").appendChild(item);
  input.value = "";
});

// Chat box (fake reply for now; connect the real AI later)
const chatInput = document.getElementById("chat-input");
const chatBox = document.getElementById("chat-box");

function addMessage(text, who) {
  const bubble = document.createElement("div");
  bubble.className = "msg " + who;      // "msg user" or "msg ai"
  bubble.textContent = text;
  chatBox.appendChild(bubble);
  chatBox.scrollTop = chatBox.scrollHeight;  // scroll to the newest message
}

function sendChat() {
  if (chatInput.value.trim() === "") return;
  const empty = chatBox.querySelector(".empty-chat");
  if (empty) empty.remove();

  addMessage(chatInput.value, "user");
  chatInput.value = "";
  setTimeout(function () {
    addMessage("(The AI's answer will go here once it's connected.)", "ai");
  }, 500);
}

document.getElementById("chat-send").addEventListener("click", sendChat);
chatInput.addEventListener("keydown", function (e) {
  if (e.key === "Enter") sendChat();   // pressing Enter also sends
});
