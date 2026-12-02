const places = 12;
const scale = 10n ** BigInt(places);

function roundedQuotient(numerator, denominator) {
    if (denominator === 0n) throw new RangeError('Division by zero');
    const negative = (numerator < 0n) !== (denominator < 0n);
    const top = numerator < 0n ? -numerator : numerator;
    const bottom = denominator < 0n ? -denominator : denominator;
    const rounded = top / bottom + (top % bottom * 2n >= bottom ? 1n : 0n);
    return negative ? -rounded : rounded;
}

export class Decimal {
    #value;

    constructor(input) {
        if (input instanceof Decimal) {
            this.#value = input.#value;
            return;
        }
        const text = String(input);
        if (!/^-?\d+(\.\d+)?$/.test(text)) throw new TypeError('Expected a decimal');
        const sign = text.startsWith('-') ? -1n : 1n;
        const [whole, fraction = ''] = text.replace(/^-/, '').split('.');
        const fractional = BigInt(fraction.padEnd(places, '0').slice(0, places));
        this.#value = sign * (BigInt(whole) * scale + fractional + (Number(fraction[places]) >= 5 ? 1n : 0n));
    }

    static #raw(value) {
        const decimal = new Decimal(0);
        decimal.#value = value;
        return decimal;
    }

    static min(...values) {
        return values.map((value) => new Decimal(value)).reduce((left, right) => left.lt(right) ? left : right);
    }

    static max(...values) {
        return values.map((value) => new Decimal(value)).reduce((left, right) => left.gt(right) ? left : right);
    }

    plus(other) { return Decimal.#raw(this.#value + new Decimal(other).#value); }
    minus(other) { return Decimal.#raw(this.#value - new Decimal(other).#value); }
    mul(other) { return Decimal.#raw(roundedQuotient(this.#value * new Decimal(other).#value, scale)); }
    div(other) { return Decimal.#raw(roundedQuotient(this.#value * scale, new Decimal(other).#value)); }
    lt(other) { return this.#value < new Decimal(other).#value; }
    gt(other) { return this.#value > new Decimal(other).#value; }
    lte(other) { return !this.gt(other); }
    isZero() { return this.#value === 0n; }

    floor() {
        const remainder = this.#value % scale;
        return Decimal.#raw(this.#value - remainder - (remainder < 0n ? scale : 0n));
    }

    decimalPlaces() { return this.toFixed().split('.')[1]?.length ?? 0; }

    toDecimalPlaces(count) {
        if (!Number.isInteger(count) || count < 0 || count > places) throw new RangeError('Invalid decimal places');
        const divisor = 10n ** BigInt(places - count);
        return Decimal.#raw(roundedQuotient(this.#value, divisor) * divisor);
    }

    toFixed(count) {
        const value = count === undefined ? this.#value : this.toDecimalPlaces(count).#value;
        const absolute = value < 0n ? -value : value;
        const fraction = String(absolute % scale).padStart(places, '0');
        const tail = count === undefined ? fraction.replace(/0+$/, '') : fraction.slice(0, count);
        return `${value < 0n ? '-' : ''}${absolute / scale}${tail ? '.' + tail : ''}`;
    }
}
