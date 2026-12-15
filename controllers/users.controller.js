import mongoose from "mongoose"
import configs from "../config/config.js"
import { generateOtp } from "../libs/generateOTP.js"
import transporter from "../libs/mailTransportter.js"
import { errorRes, successRes } from "../libs/responseHandler.js"
import Users from "../models/users.models.js"
import jwt from "jsonwebtoken"
import bcrypt from "bcryptjs"

const registerUser = async (req, res) => {
    try {
        const { userName, name, email, password, role, branch, phone } = req.body;
        if (!email || !password || String(password).length < 6) {
            return errorRes(res, 400, "Valid email and password (min 6 chars) are required!", null);
        }

        const isPublicSignup = req.path === "/register" || req.originalUrl?.includes("/register");
        const assignedRole = isPublicSignup ? 'CASHIER' : (role || 'CASHIER');

        const salt = await bcrypt.genSalt(10)
        const OTP = generateOtp()
        const hashedPassword = await bcrypt.hash(password, salt);
        
        const newUser = await Users.create({
            userName: userName || email?.split('@')[0] || `user_${Date.now()}`,
            name: name || userName || '',
            email,
            password: hashedPassword,
            role: assignedRole,
            branch: branch || 'Karachi HQ',
            phone: phone || '',
            isActive: true,
            otp: OTP
        });

        try {
            if (configs.SMTP_USER && configs.SMTP_PASS) {
                await transporter.sendMail({
                    from: configs.SMTP_USER,
                    to: email,
                    subject: "Please Verify Your Email",
                    html: `<h1>Welcome to Exclusive Mart ERP</h1>
              <p>Your account has been created.</p>
              <b>Your OTP is ${OTP}</b>`
                });
            }
        } catch (mailErr) {
            console.warn("Mail sending skipped:", mailErr.message);
        }

        const safeUser = newUser.toObject();
        delete safeUser.password;
        delete safeUser.otp;

        successRes(res, 201, "User created successfully!", safeUser);
    } catch (error) {
        errorRes(res, 400, error.message || "Something went wrong, please try later!", null);
    }
};

const getAllUser = async (req, res) => {
    try {
        const response = await Users.find().select("-password -otp").sort({ createdAt: -1 });
        successRes(res, 200, "Users Fetched", response);
    } catch (error) {
        errorRes(res, 400, "Error While Getting Users from Database", null);
    }
};

const verifyOTP = async (req, res) => {
    try {
        const email = req.body?.email || req.query?.email;
        const otp = req.body?.otp || req.query?.otp;
        if (!email || !otp) {
            return errorRes(res, 400, "Email and OTP are required!", null);
        }
        const user = await Users.findOne({ email });
        if (!user) {
            return errorRes(res, 404, "User not Found with this Email!", null);
        }
        if (String(user.otp) !== String(otp)) {
            return errorRes(res, 400, "Invalid OTP ! Verification Failed.", null);
        }
        user.isActive = true;
        user.otp = null;
        await user.save();
        return successRes(res, 200, "Email Verified Successfully! You can Login with Your Email", null);
    } catch (error) {
        return errorRes(res, 500, error.message || "Something went wrong during Verification!", null);
    }
};

const loginUser = async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) {
            return res.status(400).json({ success: false, message: "Email and Password required" });
        }

        const user = await Users.findOne({ email });
        if (!user) {
            return res.status(400).json({ success: false, message: "User not found" });
        }

        if (!user.isActive) {
            return res.status(403).json({ success: false, message: "Account is deactivated. Please contact admin." });
        }

        const isMatched = await bcrypt.compare(password, user.password);
        if (!isMatched) {
            return res.status(400).json({ success: false, message: "Invalid Credentials" });
        }

        const token = jwt.sign(
            { id: user.id, role: user.role },
            configs.JWT_SECRET,
            { expiresIn: '9h' }
        );

        return res.status(200).json({ 
            success: true, 
            token: token,
            user: {
                id: user._id,
                userName: user.userName,
                name: user.name || user.userName,
                email: user.email,
                role: user.role || 'CASHIER',
                branch: user.branch || 'Karachi HQ',
                phone: user.phone || '',
                isActive: user.isActive
            }
        });

    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

const updateUser = async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ success: false, message: "Invalid user ID" });
        }

        const allowedFields = ['userName', 'name', 'email', 'role', 'branch', 'phone', 'isActive', 'password'];
        const updateData = {};
        for (const key of allowedFields) {
            if (req.body[key] !== undefined) {
                updateData[key] = req.body[key];
            }
        }
        
        // Agar password update ho raha hai toh usko hash karein
        if (updateData.password) {
            if (String(updateData.password).length < 6) {
                return res.status(400).json({ success: false, message: "Password must be at least 6 characters" });
            }
            const salt = await bcrypt.genSalt(10);
            updateData.password = await bcrypt.hash(updateData.password, salt);
        }

        const updated = await Users.findByIdAndUpdate(id, updateData, {
            new: true,
            runValidators: true
        }).select("-password -otp");
        if (!updated) return res.status(404).json({ success: false, message: "User not found" });
        return res.status(200).json({ success: true, data: updated });
    } catch (error) {
        return res.status(400).json({ success: false, message: error.message });
    }
};

const deleteUser = async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ success: false, message: "Invalid user ID" });
        }
        const deleted = await Users.findByIdAndDelete(id);
        if (!deleted) return res.status(404).json({ success: false, message: "User not found" });
        return res.status(200).json({ success: true, message: "User deleted successfully" });
    } catch (error) {
        return res.status(400).json({ success: false, message: error.message });
    }
};

const resendOtp = async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) {
            return errorRes(res, 400, "Email is required", null);
        }
        const user = await Users.findOne({ email });
        if (!user) {
            return errorRes(res, 404, "User Not Found", null);
        }
        if (user.isActive) {
            return errorRes(res, 400, "This User is Already Verified , Please Login", null);
        }
        const newOTP = generateOtp();
        user.otp = newOTP;
        await user.save();
        try {
            if (configs.SMTP_USER && configs.SMTP_PASS) {
                await transporter.sendMail({
                    from: configs.SMTP_USER,
                    to: email,
                    subject: "Please Verify Your Email",
                    html: `<h1>Please Verify Your Email Account</h1>
              <p>Your OTP is ${newOTP}</p>`
                });
            }
        } catch (mailErr) {
            console.warn("Mail send skipped:", mailErr.message);
        }

        successRes(res, 200, "OTP Resend, Please Check your Email", null);
    } catch (error) {
        errorRes(res, 400, error.message || "Error Occurred", null);
    }
};

export { registerUser, getAllUser, verifyOTP, loginUser, resendOtp, updateUser, deleteUser };