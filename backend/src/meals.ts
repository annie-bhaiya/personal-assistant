import { DateTime } from "luxon";
export const zone = "Asia/Kolkata";
export const menu = [
  [
    ["Aloo paratha", "Chutney", "Curd", "Corn flakes"],
    ["Rajma", "Cabbage/matar/seasonal veg", "Roti", "Jeera rice", "Curd"],
    ["Aloo palak", "Arhar dal", "Roti", "Rice", "Cold custard with fruits"],
  ],
  [
    [
      "Poha",
      "Green chutney",
      "Fruits/2 eggs",
      "Dalia and cornflakes",
      "Bread and butter",
    ],
    [
      "Baingan bharta/Aloo matar",
      "Black masoor",
      "Roti",
      "Rice",
      "Boondi raita",
    ],
    ["Gravy Manchurian", "Dal tadka", "Roti", "Fried rice", "Boondi laddu"],
  ],
  [
    [
      "Idli",
      "Sambhar and coconut chutney",
      "Fruits/2 eggs",
      "Dalia",
      "Bread and butter",
    ],
    ["Kadhi pakora", "Aloo zeera", "Roti", "Jeera rice", "Roasted papad"],
    [
      "Paneer lababdar/chicken",
      "Moong masoor dal",
      "Roti",
      "Rice",
      "Gulab jamun",
    ],
  ],
  [
    [
      "Mix paratha (gobhi, pyaz, aloo)",
      "Dahi",
      "Fruits/2 eggs",
      "Corn flakes",
      "Chutney",
    ],
    ["Sitaful", "White chole", "Poori", "Khichdi", "Boondi raita"],
    ["Mix veg", "Dal fry", "Roti", "Rice", "Sewai kheer"],
  ],
  [
    [
      "Uttapam",
      "Sambhar and coconut chutney",
      "Dalia",
      "Fruits",
      "Bread and butter",
    ],
    ["Kala chana", "Mix dal", "Roti", "Jeera rice", "Buttermilk"],
    ["Matar paneer/Egg curry", "Chana dal", "Roti", "Rice", "Besan barfi"],
  ],
  [
    ["Methi paratha", "Aloo tamatar sabji", "Dalia", "Bread and butter"],
    ["Malai kofta", "Masoor dal", "Roti", "Rice"],
    [
      "Soya nuggets",
      "Dal makhani",
      "Roti",
      "Jeera rice",
      "Sooji halwa/Gajar halwa",
    ],
  ],
  [
    [
      "Masala onion dosa",
      "Sambhar and coconut chutney",
      "Dalia",
      "Bread and butter",
    ],
    ["Bhature", "Chole", "Rice", "Fried mirch", "Masala chaach"],
    [
      "Veg biryani/Chicken biryani",
      "Aloo soyabean",
      "Roti",
      "Rice",
      "Ice cream/Viennetta",
    ],
  ],
];
export const common = {
  breakfast: [
    "Milk (200 ml)",
    "Jam",
    "Sprouts (black chana and moong)",
    "Coffee",
    "Tea bag",
    "Amul Pro",
  ],
  lunchAndDinner: [
    "Salad: beetroot, onion, carrot, tomato, cucumber, lemon and pickle",
  ],
};
export const servings = [
  [0, "Breakfast", 7, 30],
  [1, "Lunch", 12, 0],
  [2, "Dinner", 19, 30],
] as const;
export function meals(from: string, to: string) {
  const result = [];
  let day = DateTime.fromISO(from).setZone(zone).startOf("day");
  const end = DateTime.fromISO(to).setZone(zone);
  for (; day < end; day = day.plus({ days: 1 })) {
    for (const [i, name, hour, minute] of servings) {
      const start = day.set({ hour, minute });
      const finish = start.plus({ hours: 2 });
      if (
        finish.toMillis() <= DateTime.fromISO(from).toMillis() ||
        start >= end
      )
        continue;
      result.push({
        id: `meal:${day.toISODate()}:${i}`,
        source: "mess",
        title: `Mess ${name}`,
        start: start.toISO(),
        end: finish.toISO(),
        status: "confirmed",
        items: menu[day.weekday - 1][i],
        common: i === 0 ? common.breakfast : common.lunchAndDinner,
      });
    }
  }
  return result;
}
