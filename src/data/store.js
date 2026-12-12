import fs from 'fs';

const FILE = new URL('../../data.json', import.meta.url);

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
    tag: 'Bestseller'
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
    tag: 'Popular'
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
    tag: 'New'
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
    tag: 'Trending'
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
    tag: 'Loved'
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
    tag: 'Premium'
  },
  {
    id: 7,
    name: 'Statement Jewellery Set',
    category: 'Jewellery',
    price: 599,
    mrp: 2499,
    days: '3 days',
    sizes: ['Free Size'],
    image: 'https://images.unsplash.com/photo-1617038220319-276d3cfab638?w=900',
    stock: 12,
    tag: 'Add-on'
  },
  {
    id: 8,
    name: 'Modern Occasion Gown',
    category: 'Gowns',
    price: 1999,
    mrp: 7499,
    days: '3 days',
    sizes: ['S', 'M', 'L'],
    image: 'https://images.unsplash.com/photo-1539008835657-9e8e9680c956?w=900',
    stock: 4,
    tag: 'Editorial'
  }
];

export const initialBookings = [
  {
    id: 'SZ-9042',
    createdAt: new Date(Date.now() - 3600000 * 4).toISOString(),
    customer: {
      name: 'Pooja Sharma',
      email: 'pooja.sharma@example.com',
      phone: '+91 98201 44521',
      address: 'A-402, Oberoi Sky Heights, Lokhandwala',
      city: 'Mumbai',
      pincode: '400053'
    },
    items: [
      {
        id: 1,
        name: 'Embroidered Red Bridal Lehenga',
        category: 'Lehengas',
        price: 2499,
        size: 'M',
        days: '3 days',
        image: 'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=900'
      }
    ],
    dates: {
      from: '2026-12-14',
      to: '2026-12-17'
    },
    status: 'pending_approval',
    total: 2499,
    securityDeposit: 1500,
    advancePaid: 3999,
    paymentMethod: 'UPI / Razorpay'
  },
  {
    id: 'SZ-9041',
    createdAt: new Date(Date.now() - 3600000 * 26).toISOString(),
    customer: {
      name: 'Rohan Mehta',
      email: 'rohan.mehta@example.com',
      phone: '+91 98112 88410',
      address: 'Villa 18, Palm Meadows, Whitefield',
      city: 'Bengaluru',
      pincode: '560066'
    },
    items: [
      {
        id: 2,
        name: 'Classic Ivory Sherwani',
        category: 'Menswear',
        price: 1899,
        size: 'L',
        days: '3 days',
        image: 'https://images.unsplash.com/photo-1598033129183-c4f50c736f10?w=900'
      }
    ],
    dates: {
      from: '2026-12-13',
      to: '2026-12-16'
    },
    status: 'in_prep',
    total: 1899,
    securityDeposit: 1500,
    advancePaid: 3399,
    paymentMethod: 'Credit Card'
  },
  {
    id: 'SZ-9039',
    createdAt: new Date(Date.now() - 3600000 * 52).toISOString(),
    customer: {
      name: 'Ananya Verma',
      email: 'ananya.v@example.com',
      phone: '+91 97170 33219',
      address: '42 Golf Course Road, DLF Phase 5',
      city: 'Gurugram',
      pincode: '122002'
    },
    items: [
      {
        id: 3,
        name: 'Rose Gold Evening Gown',
        category: 'Gowns',
        price: 1699,
        size: 'S',
        days: '3 days',
        image: 'https://images.unsplash.com/photo-1566174053879-31528523f8ae?w=900'
      }
    ],
    dates: {
      from: '2026-12-12',
      to: '2026-12-15'
    },
    status: 'dispatched',
    total: 1699,
    securityDeposit: 1200,
    advancePaid: 2899,
    paymentMethod: 'UPI / NetBanking',
    deliveryRider: {
      name: 'Sunil Yadav',
      phone: '+91 99887 11223',
      vehicle: 'Hero EV (DL-08-EV-4122)'
    }
  },
  {
    id: 'SZ-9038',
    createdAt: new Date(Date.now() - 3600000 * 96).toISOString(),
    customer: {
      name: 'Kavita Chawla',
      email: 'kavita.c@example.com',
      phone: '+91 98450 67120',
      address: 'B-12 Defence Colony',
      city: 'New Delhi',
      pincode: '110024'
    },
    items: [
      {
        id: 5,
        name: 'Blush Pink Designer Saree',
        category: 'Sarees',
        price: 1299,
        size: 'Free Size',
        days: '3 days',
        image: 'https://images.unsplash.com/photo-1617627143750-d86bc21e42bb?w=900'
      }
    ],
    dates: {
      from: '2026-12-10',
      to: '2026-12-13'
    },
    status: 'delivered',
    total: 1299,
    securityDeposit: 1000,
    advancePaid: 2299,
    paymentMethod: 'UPI'
  },
  {
    id: 'SZ-9035',
    createdAt: new Date(Date.now() - 3600000 * 150).toISOString(),
    customer: {
      name: 'Aditya Singhania',
      email: 'aditya.s@example.com',
      phone: '+91 99200 81234',
      address: '702 Sea Face Apartment, Worli',
      city: 'Mumbai',
      pincode: '400018'
    },
    items: [
      {
        id: 6,
        name: 'Emerald Celebration Lehenga',
        category: 'Lehengas',
        price: 2799,
        size: 'M',
        days: '3 days',
        image: 'https://images.unsplash.com/photo-1518611012118-696072aa579a?w=900'
      }
    ],
    dates: {
      from: '2026-12-05',
      to: '2026-12-08'
    },
    status: 'completed',
    total: 2799,
    securityDeposit: 2000,
    advancePaid: 4799,
    paymentMethod: 'Credit Card',
    depositRefunded: true
  }
];

export const initialReturns = [
  {
    id: 'RET-401',
    orderId: 'SZ-9038',
    customer: 'Kavita Chawla',
    phone: '+91 98450 67120',
    item: 'Blush Pink Designer Saree',
    reason: 'Rental period concluded • Requesting doorstep pickup',
    status: 'Scheduled Pickup',
    deposit: 1000,
    createdAt: new Date(Date.now() - 3600000 * 12).toISOString()
  },
  {
    id: 'RET-399',
    orderId: 'SZ-9035',
    customer: 'Aditya Singhania',
    phone: '+91 99200 81234',
    item: 'Emerald Celebration Lehenga',
    reason: 'Event completed on 8th Dec • Garment quality verified',
    status: 'Refund Processed',
    deposit: 2000,
    createdAt: new Date(Date.now() - 3600000 * 72).toISOString()
  }
];

export const initialPartnerListings = [
  {
    id: 'PL-101',
    outfitName: 'Heritage Velvet Zardozi Bridal Lehenga',
    category: 'Lehengas',
    retailPrice: 85000,
    rentalPrice: 4200,
    days: '3 days',
    size: 'M',
    city: 'Mumbai',
    ownerName: 'Meera Singhania Boutique',
    ownerPhone: '+91 98201 54321',
    ownerEmail: 'meera@singhaniaboutique.com',
    status: 'Pending Review',
    image: 'https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=900',
    description: 'Authentic pure velvet bridal lehenga with intricate dabka & zardozi hand embroidery, dry-cleaned and steam pressed.',
    createdAt: new Date(Date.now() - 3600000 * 18).toISOString()
  },
  {
    id: 'PL-102',
    outfitName: 'Royal Jodhpuri Raw Silk Bandhgala',
    category: 'Menswear',
    retailPrice: 48000,
    rentalPrice: 2800,
    days: '3 days',
    size: 'L',
    city: 'Jaipur / Delhi NCR',
    ownerName: 'Raghavendra Designs',
    ownerPhone: '+91 98111 22334',
    ownerEmail: 'raghav@designs.in',
    status: 'Approved',
    image: 'https://images.unsplash.com/photo-1598033129183-c4f50c736f10?w=900',
    description: 'Pure raw silk navy blue bandhgala with custom engraved brass buttons. Worn once for a high-profile photoshoot.',
    createdAt: new Date(Date.now() - 3600000 * 48).toISOString()
  }
];

const initialUsers = [
  {
    id: 1,
    name: 'Priya Sharma',
    email: 'priya.sharma@gmail.com',
    phone: '+91 98201 55432',
    role: 'customer',
    city: 'Bandra West, Mumbai',
    createdAt: new Date(Date.now() - 3600000 * 24 * 30).toISOString()
  },
  {
    id: 2,
    name: 'Rohit Verma',
    email: 'rohit.verma@techmail.in',
    phone: '+91 98711 88990',
    role: 'customer',
    city: 'Vasant Vihar, New Delhi',
    createdAt: new Date(Date.now() - 3600000 * 24 * 45).toISOString()
  },
  {
    id: 3,
    name: 'Ananya Roy',
    email: 'ananya.roy@outlook.com',
    phone: '+91 99031 77654',
    role: 'customer',
    city: 'Indiranagar, Bengaluru',
    createdAt: new Date(Date.now() - 3600000 * 24 * 15).toISOString()
  },
  {
    id: 4,
    name: 'Vikramaditya Singhania',
    email: 'vikram.singhania@corp.in',
    phone: '+91 98199 44321',
    role: 'customer',
    city: 'Alipore, Kolkata',
    createdAt: new Date(Date.now() - 3600000 * 24 * 60).toISOString()
  },
  {
    id: 5,
    name: 'Meera Nair',
    email: 'meera.nair@singhaniaboutique.com',
    phone: '+91 98230 11223',
    role: 'partner',
    city: 'Jubilee Hills, Hyderabad',
    createdAt: new Date(Date.now() - 3600000 * 24 * 90).toISOString()
  },
  {
    id: 6,
    name: 'Sneha Kulkarni',
    email: 'sneha.kulkarni@gmail.com',
    phone: '+91 97654 33210',
    role: 'customer',
    city: 'Koregaon Park, Pune',
    createdAt: new Date(Date.now() - 3600000 * 24 * 10).toISOString()
  }
];

export const db = fs.existsSync(FILE)
  ? JSON.parse(fs.readFileSync(FILE, 'utf8'))
  : { bookings: [...initialBookings], users: [...initialUsers], products: [...initialProducts], returns: [...initialReturns], partnerListings: [...initialPartnerListings] };

if (!Array.isArray(db.products) || db.products.length === 0) {
  db.products = [...initialProducts];
}
if (!Array.isArray(db.bookings) || db.bookings.length === 0) {
  db.bookings = [...initialBookings];
}
if (!Array.isArray(db.users) || db.users.length === 0) {
  db.users = [...initialUsers];
}
if (!Array.isArray(db.returns) || db.returns.length === 0) {
  db.returns = [...initialReturns];
}
if (!Array.isArray(db.partnerListings) || db.partnerListings.length === 0) {
  db.partnerListings = [...initialPartnerListings];
}

export const save = () => fs.writeFileSync(FILE, JSON.stringify(db, null, 2));

// Persist the populated initial data to disk
save();

export const products = db.products;
