// Menu model for restaurant businesses, plus a pizzeria starter menu that a business can
// load during setup and then edit. Starter prices are examples, not any real shop's menu.
// All money is integer cents. All kitchen timings are minutes.

export const SIZES = ["small", "medium", "large", "xlarge"] as const;
export type Size = (typeof SIZES)[number];

export const CRUSTS = ["hand_tossed", "thin", "deep_dish", "gluten_free"] as const;
export type Crust = (typeof CRUSTS)[number];

export interface SizeInfo { id: Size; label: string; inches: number }
export interface CrustInfo {
  id: Crust;
  label: string;
  surchargeCents: number;
  prepExtraMin: number;
  bakeExtraMin: number;
  /** Sizes this crust is offered in. */
  sizes: Size[];
}
export interface Topping { id: string; label: string; aliases: string[] }

export interface PizzaItem {
  kind: "pizza";
  id: string;
  name: string;
  description: string;
  /** Price by size, including the default toppings. */
  priceCents: Record<Size, number>;
  defaultToppings: string[];
  aliases: string[];
  /** false = hidden from ordering (sold out / off the menu). */
  available?: boolean;
}

export interface SimpleItem {
  kind: "side" | "drink" | "dessert";
  id: string;
  name: string;
  description: string;
  priceCents: number;
  prepMin: number;
  /** 0 = does not use the oven. */
  bakeMin: number;
  aliases: string[];
  available?: boolean;
}

export type MenuItem = PizzaItem | SimpleItem;

export interface Menu {
  /** Display name; set from the business name when loaded. */
  restaurant: string;
  isDemoData: boolean;
  taxRate: number;
  sizes: SizeInfo[];
  crusts: CrustInfo[];
  toppings: Topping[];
  /** Extra-topping price by size. */
  toppingPriceCents: Record<Size, number>;
  items: MenuItem[];
  /** Kitchen work per pizza, by size. */
  pizzaPrepMin: Record<Size, number>;
  pizzaBakeMin: Record<Size, number>;
  /** Extra prep per topping beyond plain cheese. */
  toppingPrepMin: number;
}

export const MAX_TOPPINGS_PER_PIZZA = 8;
export const MAX_QTY_PER_LINE = 20;
export const MAX_LINES_PER_ORDER = 25;

export const PIZZA_STARTER_MENU: Menu = {
  restaurant: "",
  isDemoData: true,
  taxRate: 0.06625,
  sizes: [
    { id: "small", label: 'Small 10"', inches: 10 },
    { id: "medium", label: 'Medium 12"', inches: 12 },
    { id: "large", label: 'Large 14"', inches: 14 },
    { id: "xlarge", label: 'X-Large 16"', inches: 16 },
  ],
  crusts: [
    { id: "hand_tossed", label: "Hand-tossed", surchargeCents: 0, prepExtraMin: 0, bakeExtraMin: 0, sizes: ["small", "medium", "large", "xlarge"] },
    { id: "thin", label: "Thin & crispy", surchargeCents: 0, prepExtraMin: 0, bakeExtraMin: -1, sizes: ["small", "medium", "large", "xlarge"] },
    { id: "deep_dish", label: "Deep dish", surchargeCents: 300, prepExtraMin: 1.5, bakeExtraMin: 6, sizes: ["medium", "large"] },
    { id: "gluten_free", label: "Gluten-free", surchargeCents: 350, prepExtraMin: 1, bakeExtraMin: 0, sizes: ["small"] },
  ],
  toppings: [
    { id: "pepperoni", label: "Pepperoni", aliases: ["pep", "peps", "roni"] },
    { id: "sausage", label: "Italian sausage", aliases: ["sausage", "italian sausage"] },
    { id: "bacon", label: "Bacon", aliases: [] },
    { id: "ham", label: "Ham", aliases: [] },
    { id: "meatball", label: "Meatball", aliases: ["meatballs"] },
    { id: "grilled_chicken", label: "Grilled chicken", aliases: ["chicken"] },
    { id: "anchovies", label: "Anchovies", aliases: ["anchovy"] },
    { id: "mushrooms", label: "Mushrooms", aliases: ["mushroom", "shrooms"] },
    { id: "onions", label: "Red onions", aliases: ["onion", "red onion"] },
    { id: "green_peppers", label: "Green peppers", aliases: ["peppers", "bell peppers", "green pepper"] },
    { id: "black_olives", label: "Black olives", aliases: ["olives", "olive"] },
    { id: "jalapenos", label: "Jalapeños", aliases: ["jalapeno", "jalapenos", "hot peppers"] },
    { id: "spinach", label: "Spinach", aliases: [] },
    { id: "tomatoes", label: "Fresh tomatoes", aliases: ["tomato", "tomatoes"] },
    { id: "pineapple", label: "Pineapple", aliases: [] },
    { id: "basil", label: "Fresh basil", aliases: ["basil"] },
    { id: "ricotta", label: "Ricotta", aliases: [] },
    { id: "extra_cheese", label: "Extra cheese", aliases: ["double cheese", "more cheese"] },
  ],
  toppingPriceCents: { small: 125, medium: 150, large: 200, xlarge: 250 },
  pizzaPrepMin: { small: 2, medium: 2.5, large: 3, xlarge: 3.5 },
  pizzaBakeMin: { small: 8, medium: 9, large: 10, xlarge: 11 },
  toppingPrepMin: 0.3,
  items: [
    {
      kind: "pizza", id: "cheese", name: "Classic Cheese",
      description: "San Marzano tomato sauce, whole-milk mozzarella.",
      priceCents: { small: 1100, medium: 1400, large: 1700, xlarge: 2000 },
      defaultToppings: [], aliases: ["cheese pizza", "plain", "plain cheese", "build your own", "byo"],
    },
    {
      kind: "pizza", id: "pepperoni", name: "Pepperoni",
      description: "Cup-and-char pepperoni over mozzarella.",
      priceCents: { small: 1250, medium: 1550, large: 1900, xlarge: 2250 },
      defaultToppings: ["pepperoni"], aliases: ["pepperoni pizza", "pep pizza"],
    },
    {
      kind: "pizza", id: "margherita", name: "Margherita",
      description: "Fresh mozzarella, tomatoes, basil, olive oil.",
      priceCents: { small: 1300, medium: 1600, large: 1950, xlarge: 2300 },
      defaultToppings: ["tomatoes", "basil"], aliases: ["marg", "margarita"],
    },
    {
      kind: "pizza", id: "supreme", name: "House Supreme",
      description: "Pepperoni, sausage, mushrooms, onions, green peppers, black olives.",
      priceCents: { small: 1550, medium: 1900, large: 2350, xlarge: 2750 },
      defaultToppings: ["pepperoni", "sausage", "mushrooms", "onions", "green_peppers", "black_olives"],
      aliases: ["supreme", "deluxe", "everything", "the works"],
    },
    {
      kind: "pizza", id: "meat_lovers", name: "Meat Lovers",
      description: "Pepperoni, sausage, bacon, ham, meatball.",
      priceCents: { small: 1550, medium: 1900, large: 2350, xlarge: 2750 },
      defaultToppings: ["pepperoni", "sausage", "bacon", "ham", "meatball"],
      aliases: ["meat lover", "meat lovers", "meat"],
    },
    {
      kind: "pizza", id: "veggie", name: "Garden Veggie",
      description: "Mushrooms, onions, green peppers, spinach, tomatoes.",
      priceCents: { small: 1450, medium: 1750, large: 2150, xlarge: 2500 },
      defaultToppings: ["mushrooms", "onions", "green_peppers", "spinach", "tomatoes"],
      aliases: ["veggie", "vegetable", "vegetarian", "garden"],
    },
    {
      kind: "pizza", id: "bbq_chicken", name: "BBQ Chicken",
      description: "BBQ sauce base, grilled chicken, red onions, mozzarella.",
      priceCents: { small: 1450, medium: 1800, large: 2200, xlarge: 2600 },
      defaultToppings: ["grilled_chicken", "onions"], aliases: ["bbq", "barbecue chicken"],
    },
    {
      kind: "pizza", id: "white", name: "White Pie",
      description: "Garlic olive oil, ricotta, mozzarella — no red sauce.",
      priceCents: { small: 1350, medium: 1650, large: 2000, xlarge: 2350 },
      defaultToppings: ["ricotta"], aliases: ["white pizza", "white pie", "bianca"],
    },
    {
      kind: "side", id: "garlic_knots", name: "Garlic Knots (6)",
      description: "Hand-tied, garlic butter, parmesan, side of marinara.",
      priceCents: 650, prepMin: 1, bakeMin: 8, aliases: ["knots", "garlic knot"],
    },
    {
      kind: "side", id: "wings", name: "Oven-Baked Wings (10)",
      description: "Buffalo or BBQ — say which in the notes. Blue cheese included.",
      priceCents: 1399, prepMin: 1.5, bakeMin: 14, aliases: ["wings", "chicken wings", "buffalo wings"],
    },
    {
      kind: "side", id: "caesar_salad", name: "Caesar Salad",
      description: "Romaine, parmesan, croutons, house Caesar.",
      priceCents: 899, prepMin: 2.5, bakeMin: 0, aliases: ["caesar", "salad"],
    },
    {
      kind: "dessert", id: "cannoli", name: "Cannoli",
      description: "Filled to order with sweet ricotta and chocolate chips.",
      priceCents: 499, prepMin: 1, bakeMin: 0, aliases: ["cannolis", "canoli"],
    },
    {
      kind: "drink", id: "soda_can", name: "Soda (can)",
      description: "Coke, Diet Coke, Sprite, or Ginger Ale.",
      priceCents: 199, prepMin: 0, bakeMin: 0, aliases: ["can", "coke", "soda", "sprite", "pop"],
    },
    {
      kind: "drink", id: "soda_2l", name: "Soda (2-liter)",
      description: "Coke, Diet Coke, or Sprite.",
      priceCents: 399, prepMin: 0, bakeMin: 0, aliases: ["2 liter", "two liter", "bottle of soda"],
    },
  ],
};
