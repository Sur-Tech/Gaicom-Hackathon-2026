"""Draw the demo images: a supplier invoice and a walk-in shelf photo.

Run:  uv run python -m src.seed.make_samples
Writes src/seed/sample_invoice.png and src/seed/sample_shelf.jpg (both are committed,
so you only need this to change them). Everything in them is fictional.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
FONT_DIRS = [Path("C:/Windows/Fonts"), Path("/Library/Fonts"), Path("/usr/share/fonts/truetype/dejavu")]


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    names = (["arialbd.ttf", "Arial Bold.ttf", "DejaVuSans-Bold.ttf"] if bold
             else ["arial.ttf", "Arial.ttf", "DejaVuSans.ttf"])
    for d in FONT_DIRS:
        for n in names:
            if (d / n).exists():
                return ImageFont.truetype(str(d / n), size)
    return ImageFont.load_default(size)


def invoice() -> Path:
    W, H = 1000, 1300
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)
    navy, grey, line = (22, 46, 84), (95, 105, 120), (215, 220, 228)

    d.rectangle([0, 0, W, 150], fill=navy)
    d.text((60, 42), "Hudson Valley Dairy Co.", font=font(40, True), fill="white")
    d.text((60, 96), "412 Creamery Rd, Chester, NY 10918  ·  (845) 555-0163  ·  billing@hvdairy.example.com",
           font=font(18), fill=(200, 210, 230))
    d.text((W - 230, 50), "INVOICE", font=font(44, True), fill="white")

    y = 200
    d.text((60, y), "BILL TO", font=font(18, True), fill=grey)
    d.text((60, y + 30), "Millburn Slice House", font=font(24, True), fill="black")
    d.text((60, y + 64), "Millburn Ave, Millburn, NJ 07041", font=font(20), fill="black")
    for i, (k, v) in enumerate([("Invoice #", "HVD-20417"), ("Invoice date", "Dec 3, 2026"),
                                ("Terms", "Net 14"), ("Due date", "Dec 17, 2026")]):
        d.text((600, y + i * 36), k, font=font(20, True), fill=grey)
        d.text((780, y + i * 36), v, font=font(20, k == "Due date"), fill="black")

    y = 400
    d.rectangle([60, y, W - 60, y + 50], fill=(240, 243, 248))
    for x, h in [(80, "Description"), (560, "Qty"), (680, "Unit price"), (850, "Amount")]:
        d.text((x, y + 14), h, font=font(20, True), fill=navy)
    rows = [("Whole-milk mozzarella, 5 lb loaf", 8, 20.50), ("Ricotta, whole milk, 3 lb tub", 4, 10.80),
            ("Parmesan, grated, 5 lb bag", 1, 49.00), ("Heavy cream, 1/2 gal", 3, 7.25),
            ("Delivery fee", 1, 15.00)]
    y += 70
    subtotal = 0.0
    for desc, qty, price in rows:
        amt = qty * price
        subtotal += amt
        d.text((80, y), desc, font=font(20), fill="black")
        d.text((570, y), str(qty), font=font(20), fill="black")
        d.text((690, y), f"${price:,.2f}", font=font(20), fill="black")
        d.text((850, y), f"${amt:,.2f}", font=font(20), fill="black")
        y += 46
        d.line([60, y - 10, W - 60, y - 10], fill=line, width=1)

    y += 30
    tax = 0.0
    for k, v, bold in [("Subtotal", subtotal, False), ("Sales tax (food, exempt)", tax, False),
                       ("TOTAL DUE", subtotal + tax, True)]:
        d.text((560, y), k, font=font(22 if bold else 20, bold), fill=navy if bold else grey)
        d.text((850, y), f"${v:,.2f}", font=font(24 if bold else 20, bold), fill="black")
        y += 44 if not bold else 50

    d.rectangle([60, y + 40, W - 60, y + 150], outline=line, width=2)
    d.text((84, y + 62), "Please pay by Dec 17, 2026. Make checks payable to Hudson Valley Dairy Co.",
           font=font(19), fill="black")
    d.text((84, y + 100), "ACH: routing on file. Questions? Call Dana at (845) 555-0163.", font=font(19), fill=grey)
    d.text((60, H - 70), "Thank you for your business!", font=font(22, True), fill=navy)

    out = HERE / "sample_invoice.png"
    img.save(out)
    return out


def shelf() -> Path:
    W, H = 1400, 1000
    img = Image.new("RGB", (W, H), (205, 212, 218))
    d = ImageDraw.Draw(img)
    steel, shadow = (150, 158, 166), (120, 126, 134)
    shelves = [300, 610, 920]
    for y in shelves:  # wire shelving
        d.rectangle([40, y, W - 40, y + 18], fill=steel)
        d.rectangle([40, y + 18, W - 40, y + 26], fill=shadow)
    for x in (40, W - 58):
        d.rectangle([x, 20, x + 18, H - 20], fill=shadow)

    def label(x0, y0, x1, y1, text, size=18, fg="black", bg="white"):
        d.rectangle([x0, y0, x1, y1], fill=bg)
        f = font(size, True)
        lines = text.split("\n")
        ty = y0 + (y1 - y0 - len(lines) * (size + 4)) // 2
        for ln in lines:
            w = d.textlength(ln, font=f)
            d.text(((x0 + x1 - w) / 2, ty), ln, font=f, fill=fg)
            ty += size + 4

    # Top shelf: 6 mozzarella loaves (5 lb each) + 4 cans of crushed tomatoes (#10 can, 6.6 lb)
    for i in range(6):
        x = 90 + i * 105
        d.rounded_rectangle([x, 170, x + 92, 300], radius=10, fill=(250, 244, 222), outline=(210, 196, 150), width=3)
        label(x + 6, 205, x + 86, 265, "WHOLE\nMILK\nMOZZ 5 lb", size=13, bg=(255, 252, 238))
    for i in range(4):
        x = 780 + i * 140
        d.rectangle([x, 120, x + 120, 300], fill=(178, 34, 34), outline=(120, 20, 20), width=3)
        d.ellipse([x, 108, x + 120, 132], fill=(190, 190, 195), outline=(140, 140, 145), width=2)
        label(x + 8, 170, x + 112, 250, "CRUSHED\nTOMATOES\n#10 can", size=15, bg=(255, 236, 200))

    # Middle shelf: two stacks of flat pizza boxes (24 + 18) + 3 pepperoni bags (5 lb)
    for stack, (x, n) in enumerate([(90, 24), (430, 18)]):
        for j in range(n):
            y = 610 - (j + 1) * 11
            d.rectangle([x, y, x + 300, y + 10], fill=(214, 188, 150), outline=(160, 130, 95), width=1)
        mid = 610 - n * 11 // 2
        label(x + 80, mid - 16, x + 220, mid + 16, "16\" PIZZA BOX", size=15, bg=(240, 230, 210))
    for i in range(3):
        x = 840 + i * 165
        d.rounded_rectangle([x, 470, x + 140, 610], radius=18, fill=(196, 52, 46), outline=(130, 30, 26), width=3)
        label(x + 14, 505, x + 126, 575, "PEPPERONI\nsliced\n5 lb", size=15, bg=(255, 245, 235))

    # Bottom shelf: 2 cases of to-go containers (count stenciled) + 3 heads of romaine
    for i, n in enumerate([150, 150]):
        x = 90 + i * 270
        d.rectangle([x, 760, x + 240, 920], fill=(181, 151, 105), outline=(120, 95, 60), width=3)
        label(x + 30, 800, x + 210, 880, f"TO-GO\nCONTAINERS\n{n} ct", size=16, bg=(226, 206, 170))
    for i in range(3):
        x = 700 + i * 150
        d.ellipse([x, 800, x + 130, 920], fill=(92, 156, 70), outline=(55, 110, 40), width=3)
        d.ellipse([x + 25, 820, x + 105, 905], fill=(140, 196, 110))
        label(x + 15, 925, x + 115, 950, "ROMAINE", size=13, bg=(230, 245, 225))

    out = HERE / "sample_shelf.jpg"
    img.save(out, quality=90)
    return out


if __name__ == "__main__":
    print("wrote", invoice())
    print("wrote", shelf())
