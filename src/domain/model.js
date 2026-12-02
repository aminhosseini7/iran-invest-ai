export const emptyPortfolio = {
    cash: '0',
    pending: '0',
    realized: '0',
    fees: '0',
    positions: {},
    entries: []
};
export const emptySnapshot = {
    real: emptyPortfolio,
    paper: emptyPortfolio,
    marks: [],
    assumptions: null,
    signals: [],
    news: []
};
export const assetCatalog = [
    {
        id: 'foolad',
        symbol: 'فولاد',
        name: 'فولاد مبارکه اصفهان',
        market: 'equity',
        currency: 'IRR',
        unit: 'سهم',
        lot: '1',
        tradeable: true
    },
    {
        id: 'fameli',
        symbol: 'فملی',
        name: 'ملی صنایع مس ایران',
        market: 'equity',
        currency: 'IRR',
        unit: 'سهم',
        lot: '1',
        tradeable: true
    },
    {
        id: 'tala',
        symbol: 'طلا',
        name: 'صندوق طلای لوتوس',
        market: 'gold',
        currency: 'IRR',
        unit: 'واحد',
        lot: '1',
        tradeable: true
    },
    {
        id: 'ayar',
        symbol: 'عیار',
        name: 'صندوق طلای عیار',
        market: 'gold',
        currency: 'IRR',
        unit: 'واحد',
        lot: '1',
        tradeable: true
    },
    {
        id: 'yaghoot',
        symbol: 'یاقوت',
        name: 'صندوق درآمد ثابت یاقوت',
        market: 'fixed',
        currency: 'IRR',
        unit: 'واحد',
        lot: '1',
        tradeable: true
    },
    {
        id: 'kamand',
        symbol: 'کمند',
        name: 'صندوق درآمد ثابت کمند',
        market: 'fixed',
        currency: 'IRR',
        unit: 'واحد',
        lot: '1',
        tradeable: true
    },
    {
        id: 'gold18',
        symbol: 'طلای ۱۸ عیار',
        name: 'طلای ۱۸ عیار داخلی',
        market: 'gold',
        currency: 'IRR',
        unit: 'گرم',
        lot: '0.001',
        tradeable: false
    },
    {
        id: 'usdirr',
        symbol: 'دلار آزاد',
        name: 'اسکناس دلار در بازار آزاد',
        market: 'fx',
        currency: 'IRR',
        unit: 'دلار',
        lot: '1',
        tradeable: false
    },
    {
        id: 'xauusd',
        symbol: 'اونس جهانی',
        name: 'طلای جهانی',
        market: 'reference',
        currency: 'USD',
        unit: 'اونس تروا',
        lot: '1',
        tradeable: false
    },
    {
        id: 'brent',
        symbol: 'برنت',
        name: 'نفت برنت نقدی',
        market: 'reference',
        currency: 'USD',
        unit: 'بشکه',
        lot: '1',
        tradeable: false
    },
    {
        id: 'dgs10',
        symbol: 'بازده ۱۰سالهٔ آمریکا',
        name: 'بازده اوراق خزانهٔ آمریکا',
        market: 'reference',
        currency: 'PCT',
        unit: 'درصد',
        lot: '1',
        tradeable: false
    }
];
export const marketNames = {
    equity: 'سهام',
    gold: 'طلا و صندوق طلا',
    fixed: 'درآمد ثابت',
    fx: 'ارز',
    reference: 'مرجع جهانی'
};
export const currencyNames = {
    IRR: 'ریال',
    USD: 'دلار آمریکا',
    PCT: 'درصد'
};
export const entryNames = {
    deposit: 'واریز',
    withdrawal: 'برداشت',
    buy: 'خرید',
    sell: 'فروش',
    dividend: 'سود نقدی',
    expense: 'هزینه',
    settlement: 'تسویهٔ فروش',
    reversal: 'ابطال ثبت'
};
export const findAsset = (id)=>assetCatalog.find((asset)=>asset.id === id);
