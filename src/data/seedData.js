export const initialProducts = [
  {
    id: 1,
    name: 'Embroidered Red Lehenga',
    category: 'Lehengas',
    price: 2499,
    mrp: 8999,
    days: '3 days',
    sizes: ['S', 'M', 'L', 'XL'],
    image: 'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=900',
    stock: 5,
    tag: 'Bestseller',
    vendorEmail: 'vendor@stylezora.demo',
  },
  {
    id: 2,
    name: 'Classic Ivory Sherwani',
    category: 'Menswear',
    price: 1899,
    mrp: 6999,
    days: '3 days',
    sizes: ['S', 'M', 'L', 'XL'],
    image: 'https://images.unsplash.com/photo-1598033129183-c4f50c736f10?w=900',
    stock: 4,
    tag: 'Popular',
    vendorEmail: 'vendor@stylezora.demo',
  },
  {
    id: 3,
    name: 'Rose Gold Evening Gown',
    category: 'Gowns',
    price: 1699,
    mrp: 5999,
    days: '3 days',
    sizes: ['XS', 'S', 'M', 'L'],
    image: 'https://images.unsplash.com/photo-1566174053879-31528523f8ae?w=900',
    stock: 3,
    tag: 'New',
    vendorEmail: 'admin@stylezora.demo',
  },
  {
    id: 4,
    name: 'Midnight Blue Anarkali',
    category: 'Anarkalis',
    price: 1499,
    mrp: 4999,
    days: '4 days',
    sizes: ['S', 'M', 'L', 'XL'],
    image: 'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=900',
    stock: 6,
    tag: 'Trending',
  },
  {
    id: 5,
    name: 'Blush Pink Designer Saree',
    category: 'Sarees',
    price: 1299,
    mrp: 4499,
    days: '3 days',
    sizes: ['Free Size'],
    image: 'https://images.unsplash.com/photo-1617627143750-d86bc21e42bb?w=900',
    stock: 8,
    tag: 'Loved',
    vendorEmail: 'vendor@stylezora.demo',
  },
  {
    id: 6,
    name: 'Emerald Celebration Lehenga',
    category: 'Lehengas',
    price: 2799,
    mrp: 9999,
    days: '3 days',
    sizes: ['S', 'M', 'L'],
    image: 'https://images.unsplash.com/photo-1518611012118-696072aa579a?w=900',
    stock: 2,
    tag: 'Premium',
  },
  {
    id: 7,
    name: 'Statement Jewellery Set',
    category: 'Accessories',
    price: 699,
    mrp: 2499,
    days: '3 days',
    sizes: ['One Size'],
    image: 'https://images.unsplash.com/photo-1617038220319-276d3cfab638?w=900',
    stock: 10,
    tag: 'Addon',
  },
];

export const initialBookings = [
  {
    id: 'SZ-B101',
    createdAt: new Date(Date.now() - 86400000 * 2).toISOString(),
    customer: {
      name: 'Pooja Verma',
      email: 'pooja@example.com',
      phone: '9876543210',
      pin: '110001',
      address: 'Flat 402, Royal Palms, Civil Lines',
      city: 'New Delhi',
      state: 'Delhi',
    },
    total: 2499,
    paymentMethod: 'UPI / Google Pay',
    deliverySlot: 'Morning (9 AM – 1 PM)',
    occasionNote: 'Wedding Reception',
    status: 'confirmed',
    items: [
      {
        id: 1,
        name: 'Embroidered Red Lehenga',
        price: 2499,
        qty: 1,
        size: 'M',
        rental: '3 days',
        startDate: new Date(Date.now() + 86400000 * 2).toISOString().split('T')[0],
        image: 'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=900',
      },
    ],
  },
  {
    id: 'SZ-B102',
    createdAt: new Date(Date.now() - 86400000).toISOString(),
    customer: {
      name: 'Rohit Verma',
      email: 'rohit.verma@techmail.in',
      phone: '9871188990',
      pin: '110057',
      address: 'B-24 Vasant Vihar',
      city: 'New Delhi',
      state: 'Delhi',
    },
    total: 1899,
    paymentMethod: 'Card / Razorpay',
    deliverySlot: 'Afternoon (1 PM – 5 PM)',
    occasionNote: 'Sangeet Night',
    status: 'preparing',
    items: [
      {
        id: 2,
        name: 'Classic Ivory Sherwani',
        price: 1899,
        qty: 1,
        size: 'L',
        rental: '3 days',
        startDate: new Date(Date.now() + 86400000 * 3).toISOString().split('T')[0],
        image: 'https://images.unsplash.com/photo-1598033129183-c4f50c736f10?w=900',
      },
    ],
  },
];

export const initialReturns = [];
export const initialPartnerListings = [];

export const initialUsers = [
  {
    id: 1,
    name: 'Aisha Kapoor',
    email: 'aisha.kapoor@example.com',
    phone: '+91 98201 55432',
    role: 'customer',
    city: 'Bandra West, Mumbai',
    createdAt: new Date(Date.now() - 3600000 * 24 * 30).toISOString(),
  },
  {
    id: 2,
    name: 'Rohit Verma',
    email: 'rohit.verma@techmail.in',
    phone: '+91 98711 88990',
    role: 'customer',
    city: 'Vasant Vihar, New Delhi',
    createdAt: new Date(Date.now() - 3600000 * 24 * 45).toISOString(),
  },
  {
    id: 3,
    name: 'Ananya Roy',
    email: 'ananya.roy@outlook.com',
    phone: '+91 99031 77654',
    role: 'customer',
    city: 'Indiranagar, Bengaluru',
    createdAt: new Date(Date.now() - 3600000 * 24 * 15).toISOString(),
  },
  {
    id: 4,
    name: 'Vikramaditya Singhania',
    email: 'vikram.singhania@corp.in',
    phone: '+91 98199 44321',
    role: 'customer',
    city: 'Alipore, Kolkata',
    createdAt: new Date(Date.now() - 3600000 * 24 * 60).toISOString(),
  },
  {
    id: 5,
    name: 'Meera Nair',
    email: 'meera.nair@singhaniaboutique.com',
    phone: '+91 98230 11223',
    role: 'partner',
    city: 'Jubilee Hills, Hyderabad',
    createdAt: new Date(Date.now() - 3600000 * 24 * 90).toISOString(),
  },
  {
    id: 6,
    name: 'Sneha Kulkarni',
    email: 'sneha.kulkarni@gmail.com',
    phone: '+91 97654 33210',
    role: 'customer',
    city: 'Koregaon Park, Pune',
    createdAt: new Date(Date.now() - 3600000 * 24 * 10).toISOString(),
  },
];

export const initialCategories = [
  { id: 'c1', name: 'Lehengas', count: 3, active: true, desc: 'Bridal & Sangeet' },
  { id: 'c2', name: 'Sarees', count: 2, active: true, desc: 'Draped Elegance' },
  { id: 'c3', name: 'Gowns', count: 3, active: true, desc: 'Cocktail & Reception' },
  { id: 'c4', name: 'Anarkalis', count: 1, active: true, desc: 'Festive Silhouettes' },
  { id: 'c5', name: 'Menswear', count: 2, active: true, desc: 'Groomsmen & Royalty' },
  { id: 'c6', name: 'Accessories', count: 1, active: true, desc: 'Statement Jewellery' },
];

export const initialVendors = [
  { id: 'VND-101', name: 'Royal Couture', city: 'New Delhi', outfits: 42, rating: 4.9, status: 'Approved' },
  { id: 'VND-102', name: "Men's Vogue", city: 'Mumbai', outfits: 28, rating: 4.8, status: 'Approved' },
  { id: 'VND-103', name: 'Elegant Drapes', city: 'Jaipur', outfits: 35, rating: 4.9, status: 'Approved' },
  { id: 'VND-104', name: 'Bridal House', city: 'Bengaluru', outfits: 19, rating: 4.7, status: 'Pending' },
];

export const initialCoupons = [
  { id: 'cp1', code: 'STYLE20', discount: '20% OFF', minOrder: 999, uses: 312, active: true },
  { id: 'cp2', code: 'WEDDING20', discount: '20% OFF', minOrder: 1999, uses: 184, active: true },
  { id: 'cp3', code: 'FESTIVE15', discount: '15% OFF', minOrder: 1200, uses: 96, active: false },
];

export const initialBanners = [
  { id: 'bn1', title: 'The Wedding Guest Edit', slot: 'Home Hero', cta: 'Explore Looks', active: true },
  { id: 'bn2', title: 'Flat 20% Off Bridal Rentals', slot: 'Collections Promo', cta: 'Claim WEDDING20', active: true },
  { id: 'bn3', title: 'Zero Security Deposit Guarantee', slot: 'Top Announcement', cta: 'Learn More', active: true },
];

export const initialDamageReports = [
  { id: 'DMG-204', bookingId: 'SZ-B101', outfit: 'Embroidered Red Lehenga', customer: 'Ananya Singh', issue: 'Minor hem dust / bead loose', fee: 0, status: 'Resolved' },
  { id: 'DMG-205', bookingId: 'SZ-103479', outfit: 'Classic Ivory Sherwani', customer: 'Aman Gupta', issue: 'Coffee stain on cuff', fee: 350, status: 'Open' },
];

export const initialSettlements = [
  { id: 'STL-801', vendor: 'Royal Couture', vendorEmail: 'vendor@stylezora.demo', gross: 48500, commission: 14550, net: 33950, status: 'Settled' },
  { id: 'STL-802', vendor: "Men's Vogue", vendorEmail: 'mensvogue@stylezora.demo', gross: 29400, commission: 8820, net: 20580, status: 'Pending' },
  { id: 'STL-803', vendor: 'Elegant Drapes', vendorEmail: 'elegant@stylezora.demo', gross: 36200, commission: 10860, net: 25340, status: 'Pending' },
];

export const initialTickets = [
  { id: 'TKT-901', customer: 'Ananya Singh', subject: 'Need 1-day rental extension for sangeet', priority: 'High', status: 'Open' },
  { id: 'TKT-902', customer: 'Rohit Verma', subject: 'Size exchange M to L before dispatch', priority: 'Medium', status: 'Open' },
  { id: 'TKT-903', customer: 'Priya Sharma', subject: 'Pickup confirmation for tomorrow morning', priority: 'Low', status: 'Resolved' },
];

export const initialSettings = {
  storeName: 'StyleZora',
  supportEmail: 'hello@stylezora.com',
  commissionRate: 30,
  expressFee: 0,
  zeroDeposit: true,
  autoApproveListings: false,
};

export const initialPermissions = {
  vendorManageProducts: true,
  vendorViewPayouts: true,
  deliveryUpdateStatus: true,
  deliveryCollectCod: true,
};

export const initialProfiles = {
  'admin@stylezora.demo': {
    name: 'Raj Yadav',
    email: 'admin@stylezora.demo',
    phone: '9876543210',
    city: 'New Delhi',
    bio: 'StyleZora Super Admin',
    avatar: '',
    avatarTone: 'obsidian',
  },
  'vendor@stylezora.demo': {
    name: 'Royal Couture',
    email: 'vendor@stylezora.demo',
    phone: '9811122334',
    city: 'Mumbai',
    bio: 'Luxury Bridal & Ethnic Boutique',
    avatar: '',
    avatarTone: 'gold',
  },
  'delivery@stylezora.demo': {
    name: 'Arjun Logistics',
    email: 'delivery@stylezora.demo',
    phone: '9822233445',
    city: 'New Delhi',
    bio: 'StyleZora Express Dispatch Partner',
    avatar: '',
    avatarTone: 'emerald',
  },
};

export const initialAuditLogs = [
  {
    id: 'AUD-1001',
    actor: 'admin@stylezora.demo',
    role: 'admin',
    action: 'SYSTEM_INIT',
    target: 'StyleZora Control Panel',
    details: 'Initialized production operations store',
    createdAt: new Date(Date.now() - 3600000 * 2).toISOString(),
  },
];

export function buildSeedDatabase() {
  return {
    bookings: [...initialBookings],
    users: [...initialUsers],
    products: [...initialProducts],
    returns: [...initialReturns],
    partnerListings: [...initialPartnerListings],
    categories: [...initialCategories],
    vendors: [...initialVendors],
    coupons: [...initialCoupons],
    banners: [...initialBanners],
    damageReports: [...initialDamageReports],
    settlements: [...initialSettlements],
    tickets: [...initialTickets],
    settings: { ...initialSettings },
    permissions: { ...initialPermissions },
    profiles: { ...initialProfiles },
    auditLogs: [...initialAuditLogs],
  };
}
