export interface BusinessCategoryDef {
  id: string;
  slug: ApprovedCategorySlug;
  name: string;
  description: string;
  displayOrder: number;
  imageUrl: string;
  subcategories: { slug: string; name: string }[];
}

export type ApprovedCategorySlug =
  | "grocery-daily-essentials"
  | "food-restaurants"
  | "pharmacy-healthcare"
  | "fashion-footwear-accessories"
  | "beauty-personal-care"
  | "mobile-electronics-appliances"
  | "home-kitchen-furniture"
  | "hardware-electrical-building"
  | "books-stationery-office"
  | "gifts-toys-flowers-handicrafts";

export interface ShopTypeDef {
  code: string;
  name: string;
  description: string;
}

export const APPROVED_SHOP_TYPES: ShopTypeDef[] = [
  { code: "general_store", name: "General Store / Kirana", description: "Multi-category neighbourhood store" },
  { code: "supermarket", name: "Mini-Mart / Supermarket", description: "Packaged grocery & household retail" },
  { code: "restaurant_kitchen", name: "Restaurant / Cloud Kitchen", description: "Cooked meals & hot food" },
  { code: "pharmacy_chemist", name: "Pharmacy / Chemist", description: "Licensed pharmacy & healthcare" },
  { code: "fashion_boutique", name: "Fashion, Footwear & Handloom Store", description: "Apparel, footwear & handloom" },
  { code: "beauty_store", name: "Beauty & Personal Care Store", description: "Cosmetics & grooming" },
  { code: "electronics_mobile", name: "Mobile & Electronics Store", description: "Phones, gadgets & appliances" },
  { code: "home_furniture", name: "Home, Kitchen & Furniture Store", description: "Kitchenware & furniture" },
  { code: "hardware_electrical", name: "Hardware & Electrical Store", description: "Tools, electricals & building materials" },
  { code: "books_stationery", name: "Bookstore & Stationery Shop", description: "Books, school & office supplies" },
  { code: "gifts_handicrafts", name: "Gifts, Toys & Handicrafts Shop", description: "Gifts, toys, flowers & handicrafts" },
];

export const APPROVED_BUSINESS_CATEGORIES: BusinessCategoryDef[] = [
  {
    id: "cat-1",
    slug: "grocery-daily-essentials",
    name: "Grocery & Daily Essentials",
    description: "Pre-packed rice, flour, pulses, oil, spices, snacks and sealed household products",
    displayOrder: 1,
    imageUrl: "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "packaged-rice-grains", name: "Packaged Rice & Grains" },
      { slug: "packaged-flour-pulses", name: "Packaged Flour & Pulses" },
      { slug: "packaged-oil-spices", name: "Packaged Oil & Spices" },
      { slug: "packaged-snacks-beverages", name: "Packaged Snacks & Beverages" },
      { slug: "sealed-household-cleaners", name: "Sealed Household Products" },
    ],
  },
  {
    id: "cat-2",
    slug: "food-restaurants",
    name: "Food & Restaurants",
    description: "Prepared food, cooked meals, local Assamese thalis, snacks and hot food",
    displayOrder: 2,
    imageUrl: "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "assamese-thalis-meals", name: "Assamese Thalis & Meals" },
      { slug: "biryani-rice-bowls", name: "Biryani & Rice Bowls" },
      { slug: "fast-food-snacks", name: "Fast Food & Snacks" },
      { slug: "sweets-bakery", name: "Sweets & Bakery" },
      { slug: "beverages-tea", name: "Beverages & Tea" },
    ],
  },
  {
    id: "cat-3",
    slug: "pharmacy-healthcare",
    name: "Pharmacy & Healthcare",
    description: "Medicines, wellness supplements, baby care and first-aid essentials",
    displayOrder: 3,
    imageUrl: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "otc-medicines", name: "OTC Medicines & First Aid" },
      { slug: "vitamins-wellness", name: "Vitamins & Wellness" },
      { slug: "baby-maternal-care", name: "Baby & Maternal Care" },
      { slug: "medical-devices", name: "Medical Devices & Masks" },
    ],
  },
  {
    id: "cat-4",
    slug: "fashion-footwear-accessories",
    name: "Fashion, Footwear & Accessories",
    description: "Clothing, traditional Assamese & Mising handloom, footwear and accessories",
    displayOrder: 4,
    imageUrl: "https://images.unsplash.com/photo-1607082348824-0a96f2a4b9da?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "traditional-handloom", name: "Traditional Handloom & Mekhela" },
      { slug: "mens-apparel", name: "Men's Clothing" },
      { slug: "womens-apparel", name: "Women's Clothing" },
      { slug: "kids-apparel", name: "Kids' Clothing" },
      { slug: "footwear-bags", name: "Footwear & Accessories" },
    ],
  },
  {
    id: "cat-5",
    slug: "beauty-personal-care",
    name: "Beauty & Personal Care",
    description: "Skincare, haircare, grooming, cosmetics and hygiene essentials",
    displayOrder: 5,
    imageUrl: "https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "skincare-face", name: "Skincare & Face Care" },
      { slug: "haircare", name: "Haircare & Oils" },
      { slug: "bath-body-hygiene", name: "Bath, Body & Hygiene" },
      { slug: "makeup-fragrances", name: "Makeup & Fragrances" },
    ],
  },
  {
    id: "cat-6",
    slug: "mobile-electronics-appliances",
    name: "Mobile, Electronics & Appliances",
    description: "Smartphones, chargers, audio accessories, computer gear and small appliances",
    displayOrder: 6,
    imageUrl: "https://images.unsplash.com/photo-1519389950473-47ba0277781c?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "mobile-phones", name: "Mobile Phones" },
      { slug: "chargers-cables-audio", name: "Chargers, Cables & Audio" },
      { slug: "home-appliances", name: "Small Home Appliances" },
      { slug: "computer-accessories", name: "Computer & IT Accessories" },
    ],
  },
  {
    id: "cat-7",
    slug: "home-kitchen-furniture",
    name: "Home, Kitchen & Furniture",
    description: "Cookware, bell-metal utensils, storage, home decor and furniture",
    displayOrder: 7,
    imageUrl: "https://images.unsplash.com/photo-1556911220-e15b29be8c8f?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "cookware-utensils", name: "Cookware & Bell-Metal Utensils" },
      { slug: "kitchen-storage", name: "Kitchen Storage & Containers" },
      { slug: "home-furnishing", name: "Bedsheets, Curtains & Decor" },
      { slug: "furniture", name: "Chairs, Tables & Furniture" },
    ],
  },
  {
    id: "cat-8",
    slug: "hardware-electrical-building",
    name: "Hardware, Electrical & Building Materials",
    description: "Electrical switches, LED lighting, hand tools, paints and plumbing fittings",
    displayOrder: 8,
    imageUrl: "https://images.unsplash.com/photo-1581783898377-1c85bf937427?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "electrical-lighting", name: "Electricals, Switches & LEDs" },
      { slug: "hand-power-tools", name: "Hand & Power Tools" },
      { slug: "paints-adhesives", name: "Paints, Adhesives & Tapes" },
      { slug: "plumbing-building", name: "Plumbing & Building Supplies" },
    ],
  },
  {
    id: "cat-9",
    slug: "books-stationery-office",
    name: "Books, Stationery & Office Supplies",
    description: "School textbooks, exam guides, notebooks, pens and office supplies",
    displayOrder: 9,
    imageUrl: "https://images.unsplash.com/photo-1497633762265-9d179a990aa6?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "school-textbooks", name: "School & College Textbooks" },
      { slug: "competitive-exams", name: "Competitive Exam Books" },
      { slug: "notebooks-pens", name: "Notebooks, Pens & Art" },
      { slug: "office-supplies", name: "Office & Printer Supplies" },
    ],
  },
  {
    id: "cat-10",
    slug: "gifts-toys-flowers-handicrafts",
    name: "Gifts, Toys, Flowers & Handicrafts",
    description: "Gift hampers, kids' toys, fresh flowers and Assamese bamboo/tribal handicrafts",
    displayOrder: 10,
    imageUrl: "https://images.unsplash.com/photo-1513885535751-8b9238bd345a?auto=format&fit=crop&w=600&q=80",
    subcategories: [
      { slug: "bamboo-tribal-handicrafts", name: "Bamboo & Tribal Handicrafts" },
      { slug: "gift-hampers", name: "Gift Hampers & Greeting Cards" },
      { slug: "kids-toys-games", name: "Kids' Toys & Board Games" },
      { slug: "flowers-bouquets", name: "Fresh Flowers & Bouquets" },
    ],
  },
];

// Active 5 Customer Storefront Categories
export const CUSTOMER_CATEGORY_SLUGS: ApprovedCategorySlug[] = [
  "fashion-footwear-accessories",
  "beauty-personal-care",
  "mobile-electronics-appliances",
  "books-stationery-office",
  "gifts-toys-flowers-handicrafts",
];

export const CUSTOMER_STOREFRONT_CATEGORIES: BusinessCategoryDef[] =
  APPROVED_BUSINESS_CATEGORIES.filter((c) =>
    CUSTOMER_CATEGORY_SLUGS.includes(c.slug)
  );

// Prohibited grocery terms (raw meat/fish and loose weighing-machine items)
export const PROHIBITED_GROCERY_KEYWORDS = [
  "raw fish",
  "raw meat",
  "fresh fish",
  "fresh meat",
  "mutton",
  "raw chicken",
  "pork",
  "beef",
  "loose",
  "unpacked",
];
