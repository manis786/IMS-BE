import crypto from "crypto";

const generateOtp = () => {
    return crypto.randomInt(1000, 10000).toString();
};

export { generateOtp };